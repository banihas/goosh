/**
 * Pure DOM extraction for the Goosh Web Clipper.
 *
 * Given a document, the page selection, and a clip mode, produces clean
 * Markdown plus article metadata. This module never executes page scripts,
 * never reads form values/cookies/storage, and never emits raw HTML: it reads
 * only visible text and a small allowlist of attributes (href, src, alt,
 * datetime), resolves links/images to http(s) only, and strips page chrome and
 * hidden/sensitive elements first.
 */

import {
  MAX_CLIP_MARKDOWN_CHARS,
  MAX_CLIP_TITLE_CHARS,
} from '@goosh/clip-format';

export type ClipMode = 'selection' | 'article';

export interface ExtractOptions {
  /** Maximum Markdown body length; capped at MAX_CLIP_MARKDOWN_CHARS. */
  maxChars?: number;
  /** Maximum rendered block count. */
  maxBlocks?: number;
}

export interface ExtractedClip {
  title: string;
  markdown: string;
  url: string | null;
  siteName: string;
  author: string;
  publishedAt: string;
  description: string;
  /** True only when the Markdown came from the page selection. */
  selection: boolean;
  /** True when raw selection text existed, even if it fell back to article. */
  hasSelection: boolean;
  notice: string | null;
  truncated: boolean;
  charCount: number;
}

export class ClipExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClipExtractionError';
  }
}

const DEFAULT_MAX_BLOCKS = 5000;
const MIN_BLOCK_CHARS = 40;

const SKIP_TAGS: Record<string, true> = {
  SCRIPT: true,
  STYLE: true,
  NOSCRIPT: true,
  TEMPLATE: true,
  IFRAME: true,
  FRAME: true,
  FRAMESET: true,
  OBJECT: true,
  EMBED: true,
  APPLET: true,
  SVG: true,
  MATH: true,
  CANVAS: true,
  VIDEO: true,
  AUDIO: true,
  SOURCE: true,
  TRACK: true,
  FORM: true,
  INPUT: true,
  BUTTON: true,
  SELECT: true,
  OPTION: true,
  OPTGROUP: true,
  TEXTAREA: true,
  OUTPUT: true,
  PROGRESS: true,
  METER: true,
  DIALOG: true,
  NAV: true,
  HEADER: true,
  FOOTER: true,
  ASIDE: true,
  MENU: true,
  META: true,
  LINK: true,
  BASE: true,
  TITLE: true,
  HEAD: true,
  MAP: true,
  AREA: true,
};

const REMOVE_ROLES: Record<string, true> = {
  navigation: true,
  banner: true,
  contentinfo: true,
  complementary: true,
  search: true,
  dialog: true,
  alertdialog: true,
  menu: true,
  menubar: true,
  toolbar: true,
  form: true,
};

const CHROME_TOKENS: Record<string, true> = {
  share: true,
  sharing: true,
  social: true,
  comments: true,
  comment: true,
  disqus: true,
  advert: true,
  advertisement: true,
  advertising: true,
  ads: true,
  ad: true,
  promo: true,
  promoted: true,
  sponsored: true,
  related: true,
  recommended: true,
  newsletter: true,
  subscribe: true,
  subscription: true,
  cookie: true,
  cookies: true,
  breadcrumb: true,
  breadcrumbs: true,
  sidebar: true,
  navbar: true,
  navigation: true,
  menu: true,
  popup: true,
  modal: true,
  paywall: true,
  outbrain: true,
  taboola: true,
};

const BLOCK_TAGS: Record<string, true> = {
  ADDRESS: true,
  ARTICLE: true,
  ASIDE: true,
  BLOCKQUOTE: true,
  DD: true,
  DETAILS: true,
  DIV: true,
  DL: true,
  DT: true,
  FIELDSET: true,
  FIGCAPTION: true,
  FIGURE: true,
  FOOTER: true,
  FORM: true,
  H1: true,
  H2: true,
  H3: true,
  H4: true,
  H5: true,
  H6: true,
  HEADER: true,
  HR: true,
  LI: true,
  MAIN: true,
  NAV: true,
  OL: true,
  P: true,
  PRE: true,
  SECTION: true,
  SUMMARY: true,
  TABLE: true,
  UL: true,
};

interface RenderState {
  blocks: number;
  blockLimitHit: boolean;
}

interface RenderContext {
  baseUrl: string | null;
  depth: number;
  maxBlocks: number;
  state: RenderState;
}

function classesAndId(el: Element): string {
  return `${el.getAttribute('class') ?? ''} ${el.getAttribute('id') ?? ''}`;
}

function hasChromeClass(el: Element): boolean {
  const raw = classesAndId(el).toLowerCase();
  if (!raw.trim()) return false;
  for (const token of raw.split(/[\s_-]+/)) {
    if (token && CHROME_TOKENS[token] === true) return true;
  }
  return false;
}

function isHiddenByAttributes(el: Element): boolean {
  if (el.hasAttribute('hidden')) return true;
  if ((el.getAttribute('aria-hidden') ?? '').toLowerCase() === 'true') return true;
  if (el.hasAttribute('inert')) return true;
  if (el.hasAttribute('contenteditable')) return true;
  const role = (el.getAttribute('role') ?? '').trim().toLowerCase();
  if (role && REMOVE_ROLES[role] === true) return true;
  const style = (el.getAttribute('style') ?? '').toLowerCase();
  if (/(?:^|;)\s*display\s*:\s*none\b/.test(style)) return true;
  if (/(?:^|;)\s*visibility\s*:\s*hidden\b/.test(style)) return true;
  if (/(?:^|;)\s*opacity\s*:\s*0(?:[;\s]|$)/.test(style)) return true;
  return false;
}

function shouldRemoveElement(el: Element): boolean {
  if (SKIP_TAGS[el.tagName.toUpperCase()] === true) return true;
  if (isHiddenByAttributes(el)) return true;
  if (hasChromeClass(el)) return true;
  return false;
}

function isHiddenRoot(el: Element): boolean {
  return isHiddenByAttributes(el) || hasChromeClass(el);
}

function cleanInline(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTitle(value: string): string {
  const cleaned = cleanInline(value);
  return cleaned.length > MAX_CLIP_TITLE_CHARS
    ? cleaned.slice(0, MAX_CLIP_TITLE_CHARS).trimEnd()
    : cleaned;
}

function textOf(el: Element): string {
  return cleanInline(el.textContent ?? '');
}

function resolveHttpUrl(raw: string | null, baseUrl: string | null): string | null {
  if (!raw) return null;
  const value = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!value) return null;
  const withoutScheme = value.replace(/^[\s\u0000-\u001F]+/, '');
  if (/^(javascript|data|vbscript|file|blob|filesystem|about):/i.test(withoutScheme)) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = baseUrl ? new URL(value, baseUrl) : new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

function resolveBaseUrl(doc: Document): string | null {
  const candidates = [doc.baseURI, doc.location?.href];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.toString();
      }
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

function hostnameOf(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function metaContent(doc: Document, selectors: string[]): string {
  for (const selector of selectors) {
    const element = doc.querySelector(selector);
    if (!element) continue;
    const content = element.getAttribute('content') ?? element.getAttribute('value') ?? '';
    const cleaned = cleanInline(content);
    if (cleaned) return cleaned;
  }
  return '';
}

function normalizePublished(raw: string): string {
  const cleaned = cleanInline(raw).slice(0, 64);
  if (!cleaned) return '';
  const ms = Date.parse(cleaned);
  if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString();
  if (/^\d{4}-\d{2}(?:-\d{2})?$/.test(cleaned)) return cleaned;
  return '';
}

interface PageMetadata {
  title: string;
  url: string | null;
  siteName: string;
  author: string;
  publishedAt: string;
  description: string;
}

function extractMetadata(doc: Document, baseUrl: string | null): PageMetadata {
  const ogUrl = metaContent(doc, [
    'meta[property="og:url"]',
    'meta[name="og:url"]',
  ]);
  const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '';
  const locationHref = doc.location?.href ?? '';
  const url =
    resolveHttpUrl(ogUrl, baseUrl) ??
    resolveHttpUrl(canonical, baseUrl) ??
    resolveHttpUrl(locationHref, baseUrl);

  const ogTitle = metaContent(doc, [
    'meta[property="og:title"]',
    'meta[name="og:title"]',
    'meta[name="twitter:title"]',
    'meta[property="twitter:title"]',
  ]);
  const title = cleanTitle(ogTitle || doc.title || '');

  const siteName =
    metaContent(doc, [
      'meta[property="og:site_name"]',
      'meta[name="og:site_name"]',
      'meta[name="application-name"]',
    ]).slice(0, 200) || hostnameOf(url);

  const author = metaContent(doc, [
    'meta[name="author"]',
    'meta[property="article:author"]',
    'meta[name="article:author"]',
  ]).slice(0, 200);

  const publishedRaw =
    metaContent(doc, [
      'meta[property="article:published_time"]',
      'meta[name="article:published_time"]',
      'meta[itemprop="datePublished"]',
      'meta[name="date"]',
      'meta[name="pubdate"]',
      'meta[name="publishdate"]',
    ]) || '';
  const publishedAt = normalizePublished(publishedRaw);

  const description = metaContent(doc, [
    'meta[name="description"]',
    'meta[property="og:description"]',
    'meta[name="twitter:description"]',
  ]).slice(0, 1000);

  return {
    title,
    url,
    siteName,
    author,
    publishedAt,
    description,
  };
}

function scoreCandidate(el: Element): number {
  let contentLength = 0;
  let paragraphCount = 0;
  for (const node of Array.from(
    el.querySelectorAll('p, pre, blockquote, li, h1, h2, h3, h4, h5, h6'),
  )) {
    if (shouldRemoveElement(node)) continue;
    const length = textOf(node).length;
    contentLength += length;
    if (node.tagName === 'P' && length >= 20) paragraphCount += 1;
  }
  if (contentLength === 0) return Number.NEGATIVE_INFINITY;
  const totalLength = Math.max(1, textOf(el).length);
  let linkLength = 0;
  for (const link of Array.from(el.querySelectorAll('a'))) {
    if (shouldRemoveElement(link)) continue;
    linkLength += textOf(link).length;
  }
  let score = contentLength + paragraphCount * 25;
  score -= (linkLength / totalLength) * contentLength * 0.8;
  const hint = classesAndId(el).toLowerCase();
  if (/(?:article|content|entry|post|story|prose|body)/.test(hint)) {
    score += Math.min(200, contentLength * 0.1);
  }
  if (/(?:comment|sidebar|footer|header|nav|menu|widget|share|related)/.test(hint)) {
    score -= contentLength * 0.5;
  }
  return score;
}

function pickLargest(elements: Element[]): Element | null {
  let best: Element | null = null;
  let bestLength = 0;
  for (const el of elements) {
    if (isHiddenRoot(el)) continue;
    const length = textOf(el).length;
    if (length > bestLength) {
      best = el;
      bestLength = length;
    }
  }
  return best;
}

function pickArticleRoot(doc: Document): Element | null {
  const article = pickLargest(Array.from(doc.querySelectorAll('article')));
  if (article) return article;

  const main = pickLargest(
    Array.from(doc.querySelectorAll('main, [role="main"]')),
  );
  if (main) return main;

  let best: Element | null = null;
  let bestScore = 0;
  for (const candidate of Array.from(
    doc.querySelectorAll('div, section, td, [itemprop="articleBody"]'),
  )) {
    if (isHiddenRoot(candidate)) continue;
    if (textOf(candidate).length < MIN_BLOCK_CHARS) continue;
    const score = scoreCandidate(candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  if (best) return best;
  return doc.body ?? doc.documentElement;
}

function sanitizeTree(root: Element): void {
  const descendants = Array.from(root.querySelectorAll('*'));
  for (const el of descendants) {
    if (!root.contains(el)) continue;
    if (shouldRemoveElement(el)) el.remove();
  }
}

function escapeMarkdownText(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/([`*_[\]#|~])/g, '\\$1');
}

function protectLineStarts(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/^(\s*)([-+])(\s)/, '$1\\$2$3')
        .replace(/^(\s*)(\d+)([.)])(\s)/, '$1$2\\$3$4'),
    )
    .join('\n');
}

function normalizeInlineResult(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim());
  return protectLineStarts(lines.join('\n').replace(/\n{2,}/g, '\n').trim());
}

function wrapInline(marker: string, inner: string): string {
  const trimmed = inner.trim();
  if (!trimmed) return inner;
  const leading = /^\s/.test(inner) ? ' ' : '';
  const trailing = /\s$/.test(inner) ? ' ' : '';
  return `${leading}${marker}${trimmed}${marker}${trailing}`;
}

function renderCodeSpan(raw: string): string {
  const text = raw.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ');
  if (!text.trim()) return '';
  let ticks = '`';
  while (text.includes(ticks)) ticks += '`';
  const pad =
    text.startsWith('`') || text.endsWith('`') || text.startsWith(' ') || text.endsWith(' ')
      ? ' '
      : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

function markdownUrl(url: string): string {
  if (/[()<>\s]/.test(url)) {
    return `<${url.replace(/[<>]/g, (ch) => (ch === '<' ? '%3C' : '%3E'))}>`;
  }
  return url;
}

function renderImage(el: Element, ctx: RenderContext): string {
  const src = resolveHttpUrl(el.getAttribute('src'), ctx.baseUrl);
  const alt = cleanInline(el.getAttribute('alt') ?? '');
  if (!src) return alt ? escapeMarkdownText(alt) : '';
  const safeAlt = alt.replace(/[\\[\]]/g, '\\$&');
  return `![${safeAlt}](${markdownUrl(src)})`;
}

function renderInlineNodes(nodes: Node[], ctx: RenderContext): string {
  let out = '';
  for (const node of nodes) {
    if (node.nodeType === 3) {
      out += escapeMarkdownText(
        (node.nodeValue ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ''),
      );
      continue;
    }
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    if (shouldRemoveElement(el)) continue;
    const tag = el.tagName;
    switch (tag) {
      case 'BR':
        out += '\n';
        break;
      case 'CODE':
      case 'KBD':
      case 'SAMP':
        out += renderCodeSpan(el.textContent ?? '');
        break;
      case 'STRONG':
      case 'B':
        out += wrapInline('**', renderInlineNodes(Array.from(el.childNodes), ctx));
        break;
      case 'EM':
      case 'I':
        out += wrapInline('*', renderInlineNodes(Array.from(el.childNodes), ctx));
        break;
      case 'DEL':
      case 'S':
      case 'STRIKE':
        out += wrapInline('~~', renderInlineNodes(Array.from(el.childNodes), ctx));
        break;
      case 'A': {
        const href = resolveHttpUrl(el.getAttribute('href'), ctx.baseUrl);
        const label = normalizeInlineResult(
          renderInlineNodes(Array.from(el.childNodes), ctx),
        ).replace(/\n/g, ' ');
        if (href && label) out += `[${label}](${markdownUrl(href)})`;
        else out += label;
        break;
      }
      case 'IMG':
        out += renderImage(el, ctx);
        break;
      case 'SUP':
      case 'SUB':
        out += renderInlineNodes(Array.from(el.childNodes), ctx);
        break;
      default:
        out += renderInlineNodes(Array.from(el.childNodes), ctx);
        break;
    }
  }
  return out;
}

function renderParagraph(el: Element, ctx: RenderContext): string {
  return normalizeInlineResult(renderInlineNodes(Array.from(el.childNodes), ctx));
}

function renderHeading(el: Element, level: number, ctx: RenderContext): string {
  const text = normalizeInlineResult(
    renderInlineNodes(Array.from(el.childNodes), ctx),
  )
    .replace(/\n+/g, ' ')
    .trim();
  if (!text) return '';
  return `${'#'.repeat(level)} ${text}`;
}

function renderPre(el: Element): string {
  const codeEl = el.querySelector('code');
  const raw = (codeEl?.textContent ?? el.textContent ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n+$/g, '');
  if (!raw.trim()) return '';
  const classNames = `${el.getAttribute('class') ?? ''} ${codeEl?.getAttribute('class') ?? ''}`;
  const languageMatch = classNames.match(
    /(?:^|\s)(?:language|lang)-([A-Za-z0-9_+-]{1,20})(?:\s|$)/,
  );
  const language = languageMatch ? languageMatch[1] : '';
  let longestRun = 0;
  for (const match of raw.match(/`+/g) ?? []) {
    longestRun = Math.max(longestRun, match.length);
  }
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `${fence}${language}\n${raw}\n${fence}`;
}

function collectTableRows(table: Element): Element[] {
  const rows: Element[] = [];
  for (const child of Array.from(table.children)) {
    if (child.tagName === 'TR') {
      rows.push(child);
    } else if (
      child.tagName === 'THEAD' ||
      child.tagName === 'TBODY' ||
      child.tagName === 'TFOOT'
    ) {
      for (const row of Array.from(child.children)) {
        if (row.tagName === 'TR') rows.push(row);
      }
    }
  }
  return rows;
}

function renderTable(table: Element, ctx: RenderContext): string {
  const rowEls = collectTableRows(table);
  if (rowEls.length === 0) return '';
  const rows = rowEls.map((row) =>
    Array.from(row.children)
      .filter((cell) => cell.tagName === 'TD' || cell.tagName === 'TH')
      .map((cell) =>
        normalizeInlineResult(
          renderInlineNodes(Array.from(cell.childNodes), ctx),
        )
          .replace(/\n+/g, ' ')
          .replace(/(?<!\\)\|/g, '\\|'),
      ),
  );
  const columns = Math.max(...rows.map((row) => row.length));
  if (columns === 0) return '';
  const pad = (row: string[]) => [
    ...row,
    ...Array(Math.max(0, columns - row.length)).fill(''),
  ];
  const lines = [
    `| ${pad(rows[0]).join(' | ')} |`,
    `| ${Array<string>(columns).fill('---').join(' | ')} |`,
  ];
  for (const row of rows.slice(1)) {
    lines.push(`| ${pad(row).join(' | ')} |`);
  }
  return lines.join('\n');
}

function renderList(list: Element, ctx: RenderContext): string {
  const ordered = list.tagName === 'OL';
  const parsedStart = Number.parseInt(list.getAttribute('start') ?? '', 10);
  let counter = Number.isFinite(parsedStart) && parsedStart > 0 ? parsedStart : 1;
  const indent = '  '.repeat(ctx.depth);
  const renderedLines: string[] = [];
  for (const child of Array.from(list.children)) {
    if (child.tagName === 'LI') {
      const marker = ordered ? `${counter}.` : '-';
      const rendered = renderListItem(child, marker, ctx, indent);
      if (rendered) renderedLines.push(rendered);
      if (ordered) counter += 1;
      continue;
    }
    if (child.tagName === 'UL' || child.tagName === 'OL') {
      const nested = renderList(child, { ...ctx, depth: ctx.depth + 1 });
      if (nested) renderedLines.push(nested);
    }
  }
  return renderedLines.join('\n');
}

function renderListItem(
  li: Element,
  marker: string,
  ctx: RenderContext,
  indent: string,
): string {
  let inlineBuffer: Node[] = [];
  const parts: string[] = [];
  const nestedLists: string[] = [];
  const flushInline = () => {
    if (inlineBuffer.length === 0) return;
    const text = normalizeInlineResult(
      renderInlineNodes(inlineBuffer, ctx),
    ).replace(/\n+/g, ' ');
    inlineBuffer = [];
    if (text) parts.push(text);
  };
  for (const child of Array.from(li.childNodes)) {
    if (child.nodeType === 1) {
      const el = child as Element;
      if (el.tagName === 'UL' || el.tagName === 'OL') {
        flushInline();
        if (!shouldRemoveElement(el)) {
          const nested = renderList(el, { ...ctx, depth: ctx.depth + 1 });
          if (nested) nestedLists.push(nested);
        }
        continue;
      }
      if (el.tagName === 'PRE') {
        flushInline();
        if (!shouldRemoveElement(el)) {
          const code = renderPre(el);
          if (code) parts.push(code);
        }
        continue;
      }
      if (el.tagName === 'P') {
        flushInline();
        if (!shouldRemoveElement(el)) {
          const text = renderParagraph(el, ctx).replace(/\n+/g, ' ');
          if (text) parts.push(text);
        }
        continue;
      }
      if (BLOCK_TAGS[el.tagName] === true) {
        flushInline();
        if (!shouldRemoveElement(el)) {
          const rendered = renderBlockElement(el, ctx);
          if (rendered.trim()) parts.push(rendered.trim());
        }
        continue;
      }
    }
    inlineBuffer.push(child);
  }
  flushInline();
  const content = parts.join('\n').trim();
  if (!content && nestedLists.length === 0) return '';
  const prefix = `${indent}${marker} `;
  const continuationIndent = ' '.repeat(prefix.length);
  const lines = content ? content.split('\n') : [''];
  let out = `${prefix}${lines[0]}`;
  for (const line of lines.slice(1)) {
    out += `\n${continuationIndent}${line}`;
  }
  for (const nested of nestedLists) out += `\n${nested}`;
  return out;
}

function renderBlockElement(el: Element, ctx: RenderContext): string {
  if (shouldRemoveElement(el)) return '';
  const tag = el.tagName;
  if (/^H[1-6]$/.test(tag)) {
    return renderHeading(el, Number.parseInt(tag.slice(1), 10), ctx);
  }
  switch (tag) {
    case 'P':
      return renderParagraph(el, ctx);
    case 'HR':
      return '---';
    case 'PRE':
      return renderPre(el);
    case 'BLOCKQUOTE': {
      const inner = renderFlow(el, ctx);
      if (!inner.trim()) return '';
      return inner
        .split('\n')
        .map((line) => (line.trim() ? `> ${line}` : '>'))
        .join('\n');
    }
    case 'UL':
    case 'OL':
      return renderList(el, ctx);
    case 'TABLE':
      return renderTable(el, ctx);
    case 'LI':
      return renderListItem(el, '-', ctx, '  '.repeat(ctx.depth));
    case 'IMG':
      return renderImage(el, ctx);
    case 'DIV':
    case 'SECTION':
    case 'ARTICLE':
    case 'MAIN':
    case 'FIGCAPTION':
    case 'FIGURE':
    case 'DETAILS':
    case 'SUMMARY':
    case 'ADDRESS':
    case 'FIELDSET':
    case 'DL':
    case 'DT':
    case 'DD':
      return renderFlow(el, ctx);
    default: {
      const hasBlockChild = Array.from(el.children).some((child) =>
        BLOCK_TAGS[child.tagName] === true,
      );
      return hasBlockChild ? renderFlow(el, ctx) : renderParagraph(el, ctx);
    }
  }
}

function renderFlow(container: Node, ctx: RenderContext): string {
  const blocks: string[] = [];
  let inlineBuffer: Node[] = [];
  const pushBlock = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return false;
    if (ctx.state.blocks >= ctx.maxBlocks) {
      ctx.state.blockLimitHit = true;
      return false;
    }
    ctx.state.blocks += 1;
    blocks.push(trimmed);
    return true;
  };
  const flushInline = () => {
    if (inlineBuffer.length === 0) return;
    const text = normalizeInlineResult(renderInlineNodes(inlineBuffer, ctx));
    inlineBuffer = [];
    if (text) pushBlock(text);
  };
  for (const child of Array.from(container.childNodes)) {
    if (ctx.state.blockLimitHit) break;
    if (child.nodeType === 1 && BLOCK_TAGS[(child as Element).tagName] === true) {
      const el = child as Element;
      flushInline();
      if (shouldRemoveElement(el)) continue;
      pushBlock(renderBlockElement(el, ctx));
    } else {
      inlineBuffer.push(child);
    }
  }
  flushInline();
  return blocks.join('\n\n');
}

function renderRootMarkdown(
  root: Element,
  baseUrl: string | null,
  maxBlocks: number,
): { markdown: string; blockLimitHit: boolean } {
  const clone = root.cloneNode(true) as Element;
  sanitizeTree(clone);
  const state: RenderState = { blocks: 0, blockLimitHit: false };
  const ctx: RenderContext = {
    baseUrl,
    depth: 0,
    maxBlocks,
    state,
  };
  let markdown = renderFlow(clone, ctx);
  markdown = markdown
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { markdown, blockLimitHit: state.blockLimitHit };
}

interface SelectionInfo {
  fragment: DocumentFragment | null;
  hasText: boolean;
}

function readSelection(doc: Document, selection: Selection | null): SelectionInfo {
  if (!selection || selection.rangeCount === 0) {
    return { fragment: null, hasText: false };
  }
  let selectedText = '';
  try {
    selectedText = (selection.toString() ?? '').replace(/\s+/g, ' ').trim();
  } catch {
    selectedText = '';
  }
  if (!selectedText) return { fragment: null, hasText: false };
  try {
    const range = selection.getRangeAt(0);
    if (!range || range.collapsed) return { fragment: null, hasText: true };
    const ancestor = range.commonAncestorContainer;
    if (ancestor !== doc && !doc.contains(ancestor)) {
      return { fragment: null, hasText: true };
    }
    let ancestorElement: Element | null =
      ancestor.nodeType === 1 ? (ancestor as Element) : ancestor.parentElement;
    while (ancestorElement && ancestorElement !== doc.documentElement) {
      if (shouldRemoveElement(ancestorElement)) {
        return { fragment: null, hasText: true };
      }
      ancestorElement = ancestorElement.parentElement;
    }
    return { fragment: range.cloneContents(), hasText: true };
  } catch {
    return { fragment: null, hasText: true };
  }
}

function finalizeMarkdown(
  markdown: string,
  maxChars: number,
  truncatedByBlocks: boolean,
): { markdown: string; truncated: boolean } {
  let result = markdown;
  let truncated = truncatedByBlocks;
  if (truncatedByBlocks) {
    const notice = '> Clip truncated at the block limit.';
    if (result.length + notice.length + 2 > maxChars) {
      // Fall through to the character cap below, which adds its own notice.
    } else {
      result = `${result}\n\n${notice}`;
    }
  }
  if (result.length <= maxChars) return { markdown: result, truncated };
  const notice = `> Clip truncated at ${maxChars.toLocaleString('en-US')} characters.`;
  const reserve = notice.length + 2;
  if (reserve + 32 >= maxChars) {
    return { markdown: result.slice(0, maxChars).trimEnd(), truncated: true };
  }
  const budget = maxChars - reserve;
  let cut = result.slice(0, budget);
  const lastNewline = cut.lastIndexOf('\n');
  if (lastNewline > budget * 0.6) cut = cut.slice(0, lastNewline);
  cut = cut.replace(/\s+$/, '');
  const finalMarkdown = cut ? `${cut}\n\n${notice}` : notice;
  return { markdown: finalMarkdown.slice(0, maxChars), truncated: true };
}

/**
 * Extracts a clip from a live or parsed DOM document. Pure: uses no browser
 * extension APIs, network access, storage, or page form values.
 */
export function extractClip(
  doc: Document,
  selection: Selection | null,
  mode: ClipMode,
  options: ExtractOptions = {},
): ExtractedClip {
  const maxChars = Math.min(
    Math.max(1, options.maxChars ?? MAX_CLIP_MARKDOWN_CHARS),
    MAX_CLIP_MARKDOWN_CHARS,
  );
  const maxBlocks = Math.max(
    1,
    Math.floor(options.maxBlocks ?? DEFAULT_MAX_BLOCKS),
  );
  const baseUrl = resolveBaseUrl(doc);
  const metadata = extractMetadata(doc, baseUrl);
  const selectionInfo = readSelection(doc, selection);

  let markdown = '';
  let selectionUsed = false;
  let notice: string | null = null;
  let truncatedByBlocks = false;
  let articleRoot: Element | null = null;

  if (mode === 'selection' && selectionInfo.fragment) {
    const container = doc.createElement('div');
    container.appendChild(selectionInfo.fragment);
    const rendered = renderRootMarkdown(container, baseUrl, maxBlocks);
    if (rendered.markdown.trim()) {
      markdown = rendered.markdown;
      truncatedByBlocks = rendered.blockLimitHit;
      selectionUsed = true;
    }
  }

  if (!selectionUsed) {
    articleRoot = pickArticleRoot(doc);
    if (articleRoot) {
      const rendered = renderRootMarkdown(articleRoot, baseUrl, maxBlocks);
      markdown = rendered.markdown;
      truncatedByBlocks = rendered.blockLimitHit;
    }
    if (!markdown.trim()) {
      throw new ClipExtractionError(
        mode === 'selection' && selectionInfo.hasText
          ? 'The selected content had no readable text. Select normal page text and try again.'
          : 'No readable article text found on this page.',
      );
    }
    if (mode === 'selection') {
      notice = selectionInfo.hasText
        ? 'The selected content had no readable text — clipped the article instead.'
        : 'No text selected — clipped the article instead.';
    }
  }

  let title = metadata.title;
  if (!title && articleRoot) {
    const heading = articleRoot.querySelector('h1');
    title = cleanTitle(heading?.textContent ?? '');
  }
  if (!title) {
    const firstHeading = doc.querySelector('h1');
    title = cleanTitle(firstHeading?.textContent ?? '');
  }
  if (!title) title = hostnameOf(metadata.url) || 'Untitled clip';

  let publishedAt = metadata.publishedAt;
  if (!publishedAt) {
    const scopes: ParentNode[] = [];
    if (articleRoot) scopes.push(articleRoot);
    scopes.push(doc);
    for (const scope of scopes) {
      const timeEl = scope.querySelector('time[datetime]');
      const timeValue =
        timeEl?.getAttribute('datetime') ?? timeEl?.textContent ?? '';
      publishedAt = normalizePublished(timeValue);
      if (publishedAt) break;
      const dateEl = scope.querySelector('[itemprop="datePublished"]');
      const dateValue =
        dateEl?.getAttribute('datetime') ??
        dateEl?.getAttribute('content') ??
        dateEl?.textContent ??
        '';
      publishedAt = normalizePublished(dateValue);
      if (publishedAt) break;
    }
  }

  const finalized = finalizeMarkdown(markdown, maxChars, truncatedByBlocks);
  const siteName = metadata.siteName || hostnameOf(metadata.url);
  return {
    title,
    markdown: finalized.markdown,
    url: metadata.url,
    siteName,
    author: metadata.author,
    publishedAt,
    description: metadata.description,
    selection: selectionUsed,
    hasSelection: selectionInfo.hasText,
    notice,
    truncated: finalized.truncated,
    charCount: finalized.markdown.length,
  };
}
