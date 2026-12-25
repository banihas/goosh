import {
  DEFAULT_SITE_DESCRIPTION,
  type StaticSiteManifestPage,
} from './types';

export const SITE_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const TEXT_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const ATTR_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

/** Escapes untrusted text for HTML element content. */
export function escapeHtml(value: string): string {
  return String(value)
    .replace(/\u0000/g, '')
    .replace(/[&<>"']/g, (ch) => TEXT_ESCAPES[ch] ?? ch);
}

/** Escapes untrusted text for double-quoted attributes (keeps `'` readable). */
export function escapeAttr(value: string): string {
  return String(value)
    .replace(/\u0000/g, '')
    .replace(/[&<>"]/g, (ch) => ATTR_ESCAPES[ch] ?? ch);
}

/**
 * Serializes JSON for embedding in a script file. Escapes HTML-significant
 * characters and JS line separators so the payload can never close a script
 * tag or break the surrounding statement.
 */
export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export interface SafeHref {
  href: string;
  external: boolean;
}

/**
 * Allows http:, https:, mailto: and same-page `#anchor` links only. Rejects
 * javascript:, data:, vbscript:, file:, protocol-relative (`//`), absolute
 * paths, relative paths, backslashes and control characters.
 */
export function sanitizeHref(raw: string): SafeHref | null {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  if (/^(https?:|mailto:)/i.test(value)) {
    return { href: value, external: /^https?:/i.test(value) };
  }
  if (value.startsWith('#')) {
    if (!/^#[A-Za-z0-9._~%:-]*$/.test(value)) return null;
    return { href: value, external: false };
  }
  return null;
}

/** Relative href from one exported file to another (POSIX paths). */
export function relativeHref(fromPath: string, toPath: string): string {
  const fromParts = fromPath.split('/');
  fromParts.pop();
  const toParts = toPath.split('/');
  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length - 1 &&
    fromParts[common] === toParts[common]
  ) {
    common += 1;
  }
  const ups = fromParts.length - common;
  const rest = toParts.slice(common).join('/');
  return `${'../'.repeat(ups)}${rest}`;
}

export function rootPrefix(path: string): string {
  const depth = Math.max(0, path.split('/').length - 1);
  return '../'.repeat(depth);
}

/** Deterministic ASCII slug used for page/tag/collection/anchor segments. */
export function slugifySegment(value: string, maxLength = 80): string {
  const folded = value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
  const slug = folded
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return slug;
}

/** Plain code-point comparison for locale-independent deterministic order. */
export function compareCodePoints(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function collapseWhitespace(value: string): string {
  return String(value).replace(/\s+/g, ' ').trim();
}

export interface PageShellOptions {
  path: string;
  title: string;
  siteTitle: string;
  siteDescription?: string;
  description?: string;
  body: string;
  ogType?: 'website' | 'article';
  lang?: string;
  includeSearchIndex?: boolean;
}

export function renderPageShell(options: PageShellOptions): string {
  const prefix = rootPrefix(options.path);
  const fullTitle =
    options.title === options.siteTitle
      ? options.siteTitle
      : `${options.title} · ${options.siteTitle}`;
  const description =
    options.description?.trim() ||
    options.siteDescription?.trim() ||
    DEFAULT_SITE_DESCRIPTION;
  const lang =
    options.lang && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(options.lang)
      ? options.lang
      : 'en';
  const scripts = options.includeSearchIndex
    ? `<script defer src="${prefix}assets/search-index.js"></script>\n<script defer src="${prefix}assets/site.js"></script>`
    : `<script defer src="${prefix}assets/site.js"></script>`;
  return `<!doctype html>
<html lang="${escapeAttr(lang)}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeAttr(SITE_CSP)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(fullTitle)}</title>
<meta name="description" content="${escapeAttr(description)}">
<meta property="og:title" content="${escapeAttr(options.title)}">
<meta property="og:description" content="${escapeAttr(description)}">
<meta property="og:type" content="${options.ogType ?? 'website'}">
<meta property="og:site_name" content="${escapeAttr(options.siteTitle)}">
<link rel="icon" type="image/svg+xml" href="${prefix}assets/favicon.svg">
<link rel="stylesheet" href="${prefix}assets/site.css">
${scripts}
</head>
<body>
<a class="skip-link" href="#main-content">Skip to main content</a>
<header class="site-header">
<div class="site-header-inner">
<a class="site-brand" href="${prefix}index.html">${escapeHtml(options.siteTitle)}</a>
<nav class="site-nav" aria-label="Site">
<a href="${prefix}index.html">Home</a>
<a href="${prefix}search.html">Search</a>
</nav>
</div>
</header>
<main class="site-main" id="main-content" tabindex="-1">
${options.body}
</main>
<footer class="site-footer">
<div class="site-footer-inner">
<p>Static site of selected notes and documents. Works offline — no account or server required.</p>
</div>
</footer>
</body>
</html>
`;
}

export function renderHomePage(options: {
  path: 'index.html';
  siteTitle: string;
  siteDescription: string;
  docPages: StaticSiteManifestPage[];
  tagPages: Array<{ name: string; normalized: string; path: string; count: number }>;
  collectionPages: Array<{ name: string; path: string; selectedCount: number }>;
}): string {
  const docItems = options.docPages
    .map((page) => {
      const metaBits = [
        page.kind === 'shared'
          ? 'Shared note'
          : page.format
            ? formatLabelForSite(page.format)
            : '',
        page.workspaceName ? page.workspaceName : '',
        page.wordCount ? `${page.wordCount} words` : '',
      ].filter(Boolean);
      const tags = (page.tags ?? [])
        .map(
          (tag) =>
            `<span class="tag-chip">#${escapeHtml(tag)}</span>`,
        )
        .join(' ');
      return `<li class="browse-item">
<a class="browse-link" href="${escapeAttr(page.path)}">${escapeHtml(page.title)}</a>
<div class="browse-meta">${metaBits.map((bit) => `<span>${escapeHtml(bit)}</span>`).join(' ')}</div>
${tags ? `<div class="tag-list">${tags}</div>` : ''}
</li>`;
    })
    .join('\n');

  const collections = options.collectionPages.length
    ? `<section class="browse-section" aria-labelledby="collections-heading">
<h2 class="section-heading" id="collections-heading">Collections</h2>
<ul class="browse-list">
${options.collectionPages
  .map(
    (collection) => `<li class="browse-item">
<a class="browse-link" href="${escapeAttr(collection.path)}">${escapeHtml(collection.name)}</a>
<div class="browse-meta"><span>${collection.selectedCount} selected document${collection.selectedCount === 1 ? '' : 's'}</span></div>
</li>`,
  )
  .join('\n')}
</ul>
</section>`
    : '';

  const tags = options.tagPages.length
    ? `<section class="browse-section" aria-labelledby="tags-heading">
<h2 class="section-heading" id="tags-heading">Tags</h2>
<ul class="tag-list">
${options.tagPages
  .map(
    (tag) => `<li><a class="tag-chip" href="${escapeAttr(tag.path)}">#${escapeHtml(tag.name)} <span>(${tag.count})</span></a></li>`,
  )
  .join('\n')}
</ul>
</section>`
    : '';

  const body = `<section class="home-hero" aria-labelledby="home-title">
<h1 class="page-title" id="home-title">${escapeHtml(options.siteTitle)}</h1>
<p class="lede">${escapeHtml(options.siteDescription)}</p>
<ul class="home-stats" aria-label="Site summary">
<li>${options.docPages.length} page${options.docPages.length === 1 ? '' : 's'}</li>
${options.tagPages.length ? `<li>${options.tagPages.length} tag${options.tagPages.length === 1 ? '' : 's'}</li>` : ''}
${options.collectionPages.length ? `<li>${options.collectionPages.length} collection${options.collectionPages.length === 1 ? '' : 's'}</li>` : ''}
<li>Works offline</li>
</ul>
<p><a href="search.html">Search all pages</a></p>
</section>
<section class="browse-section" aria-labelledby="documents-heading">
<h2 class="section-heading" id="documents-heading">Notes and documents</h2>
${
  docItems
    ? `<ul class="browse-list">\n${docItems}\n</ul>`
    : '<p class="muted">No notes or documents were selected for this export.</p>'
}
</section>
${collections}
${tags}`;
  return renderPageShell({
    path: 'index.html',
    title: options.siteTitle,
    siteTitle: options.siteTitle,
    siteDescription: options.siteDescription,
    body,
  });
}

const FORMAT_LABELS: Record<string, string> = {
  pdf: 'PDF',
  epub: 'EPUB',
  markdown: 'Markdown note',
  html: 'HTML',
  docx: 'Word',
  text: 'Text',
  image: 'Image',
};

export function formatLabelForSite(format: string | undefined): string {
  if (!format) return '';
  return FORMAT_LABELS[format] ?? format;
}

export function renderSearchPage(options: {
  siteTitle: string;
  siteDescription: string;
  docPages: StaticSiteManifestPage[];
}): string {
  const fallback = options.docPages
    .map(
      (page) =>
        `<li><a href="${escapeAttr(page.path)}">${escapeHtml(page.title)}</a></li>`,
    )
    .join('\n');
  const body = `<section class="search-page" aria-labelledby="search-title">
<h1 class="page-title" id="search-title">Search this site</h1>
<p class="lede">Search titles, tags, headings and page text. Diacritics and letter case are ignored, and results update as you type.</p>
<form class="search-form" role="search" data-site-search-form action="search.html" method="get">
<label class="search-field" for="site-search-input">Search terms
<input class="search-input" id="site-search-input" name="q" type="search" autocomplete="off" spellcheck="false" placeholder="Try a phrase or two words" data-site-search-input>
</label>
<div class="search-actions">
<button class="search-button" type="submit">Search</button>
<button class="search-button secondary" type="button" data-site-search-clear>Clear</button>
</div>
</form>
<p class="search-status" id="site-search-status" role="status" aria-live="polite" data-site-search-status>Type a word or phrase to search this site.</p>
<ol class="search-results" aria-label="Search results" data-site-search-results></ol>
<noscript>
<p class="noscript-note">Search needs JavaScript, which is disabled in this browser. You can still browse every page below.</p>
</noscript>
<div class="browse-section" aria-labelledby="all-pages-heading">
<h2 class="section-heading" id="all-pages-heading">All pages</h2>
<ul class="browse-list">
${fallback || '<li class="browse-item">No pages in this export.</li>'}
</ul>
</div>
</section>`;
  return renderPageShell({
    path: 'search.html',
    title: 'Search',
    siteTitle: options.siteTitle,
    siteDescription: options.siteDescription,
    description: `Search ${options.siteTitle}`,
    body,
    includeSearchIndex: true,
  });
}

export function renderNotFoundPage(options: {
  siteTitle: string;
  siteDescription: string;
}): string {
  const body = `<section class="not-found" aria-labelledby="not-found-title">
<h1 class="page-title" id="not-found-title">Page not found</h1>
<p class="lede">This page is not part of the exported site.</p>
<p><a href="index.html">Back to the home page</a> · <a href="search.html">Search the site</a></p>
</section>`;
  return renderPageShell({
    path: '404.html',
    title: 'Page not found',
    siteTitle: options.siteTitle,
    siteDescription: options.siteDescription,
    body,
  });
}

export function renderTagPage(options: {
  path: string;
  tagName: string;
  pages: StaticSiteManifestPage[];
  siteTitle: string;
  siteDescription: string;
}): string {
  const items = options.pages
    .map(
      (page) => `<li class="browse-item">
<a class="browse-link" href="${escapeAttr(relativeHref(options.path, page.path))}">${escapeHtml(page.title)}</a>
<div class="browse-meta">${page.format ? `<span>${escapeHtml(formatLabelForSite(page.format))}</span>` : ''}${page.wordCount ? `<span>${page.wordCount} words</span>` : ''}</div>
</li>`,
    )
    .join('\n');
  const body = `<section class="tag-page" aria-labelledby="tag-title">
<h1 class="page-title" id="tag-title">#${escapeHtml(options.tagName)}</h1>
<p class="lede">${options.pages.length} page${options.pages.length === 1 ? '' : 's'} tagged with #${escapeHtml(options.tagName)}.</p>
<ul class="browse-list">
${items}
</ul>
<p><a href="${relativeHref(options.path, 'index.html')}">All pages</a></p>
</section>`;
  return renderPageShell({
    path: options.path,
    title: `#${options.tagName}`,
    siteTitle: options.siteTitle,
    siteDescription: options.siteDescription,
    description: `Pages tagged ${options.tagName}`,
    body,
  });
}

export function renderCollectionPage(options: {
  path: string;
  collectionName: string;
  pages: StaticSiteManifestPage[];
  siteTitle: string;
  siteDescription: string;
}): string {
  const items = options.pages
    .map(
      (page) => `<li class="browse-item">
<a class="browse-link" href="${escapeAttr(relativeHref(options.path, page.path))}">${escapeHtml(page.title)}</a>
<div class="browse-meta">${page.format ? `<span>${escapeHtml(formatLabelForSite(page.format))}</span>` : ''}${page.wordCount ? `<span>${page.wordCount} words</span>` : ''}</div>
${page.tags && page.tags.length ? `<div class="browse-meta">${page.tags.map((tag) => `<span class="tag-chip">#${escapeHtml(tag)}</span>`).join(' ')}</div>` : ''}
</li>`,
    )
    .join('\n');
  const body = `<section class="collection-page" aria-labelledby="collection-title">
<h1 class="page-title" id="collection-title">${escapeHtml(options.collectionName)}</h1>
<p class="lede">${options.pages.length ? `${options.pages.length} selected document${options.pages.length === 1 ? '' : 's'} included in this export.` : 'No documents from this collection are included in this export.'}</p>
${
  items
    ? `<ul class="browse-list">\n${items}\n</ul>`
    : '<p class="placeholder">Select member documents on the publish screen to include them.</p>'
}
<p><a href="${relativeHref(options.path, 'index.html')}">All pages</a></p>
</section>`;
  return renderPageShell({
    path: options.path,
    title: options.collectionName,
    siteTitle: options.siteTitle,
    siteDescription: options.siteDescription,
    description: `Collection: ${options.collectionName}`,
    body,
  });
}
