/**
 * Self-contained static site assets: CSS, classic-script client search, and
 * favicon. No external fonts, URLs, imports, CDNs or network calls.
 */

export const SITE_CSS = `/* Goosh static site export — self-contained, system fonts only. */
:root {
  color-scheme: light dark;
  --bg: #faf4ed;
  --panel: #fffaf3;
  --panel-alt: #f2e9e1;
  --text: #464261;
  --muted: #6f6189;
  --accent: #79586b;
  --link: #79586b;
  --border: #dfdad9;
  --code-bg: #f2e9e1;
  --mark-bg: #f6c177;
  --mark-text: #191724;
  --focus: #6f6189;
  --font-ui: system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
  --font-display: Georgia, 'Iowan Old Style', 'Times New Roman', serif;
  --font-code: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace;
  --measure: 72ch;
  --radius: 10px;
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #232136;
    --panel: #2a273f;
    --panel-alt: #393552;
    --text: #e0def4;
    --muted: #b8b5cd;
    --accent: #ea9a97;
    --link: #ea9a97;
    --border: #44415a;
    --code-bg: #2a283e;
    --mark-bg: #f6c177;
    --mark-text: #191724;
    --focus: #c4a7e7;
  }
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html {
  -webkit-text-size-adjust: 100%;
  scroll-behavior: smooth;
}

body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-ui);
  font-size: 1.05rem;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

img {
  max-width: 100%;
  height: auto;
}

a {
  color: var(--link);
  text-decoration-thickness: 0.08em;
  text-underline-offset: 0.16em;
}

a:hover {
  text-decoration-thickness: 0.14em;
}

:focus-visible {
  outline: 3px solid var(--focus);
  outline-offset: 2px;
  border-radius: 4px;
}

.skip-link {
  position: absolute;
  left: 0.75rem;
  top: -100px;
  z-index: 10;
  padding: 0.65rem 1rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  color: var(--text);
  font-weight: 700;
}

.skip-link:focus {
  top: 0.75rem;
}

.site-header {
  border-bottom: 1px solid var(--border);
  background: var(--panel);
}

.site-header-inner,
.site-footer-inner,
.site-main {
  width: min(100% - 2rem, 60rem);
  margin-inline: auto;
}

.site-header-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 1.25rem;
  padding: 0.75rem 0;
}

.site-brand {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--text);
  font-family: var(--font-display);
  font-size: 1.2rem;
  font-weight: 700;
  text-decoration: none;
}

.site-nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.5rem;
}

.site-nav a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 0.75rem;
  border-radius: 999px;
  color: var(--muted);
  font-weight: 600;
  font-size: 0.95rem;
  text-decoration: none;
}

.site-nav a:hover {
  background: var(--panel-alt);
  color: var(--text);
}

.site-main {
  padding: 2.25rem 0 3rem;
  max-width: 60rem;
}

.site-main:focus {
  outline: none;
}

.site-footer {
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 0.85rem;
}

.site-footer-inner {
  padding: 1.25rem 0 2rem;
}

.page-title {
  margin: 0 0 0.35rem;
  font-family: var(--font-display);
  font-size: clamp(1.85rem, 3.4vw, 2.6rem);
  line-height: 1.15;
  text-wrap: balance;
}

.lede {
  max-width: 58ch;
  margin: 0 0 1.5rem;
  color: var(--muted);
  font-size: 1.05rem;
  text-wrap: pretty;
}

.home-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 0.75rem;
  margin: 0 0 1.25rem;
  padding: 0;
  list-style: none;
  color: var(--muted);
  font-size: 0.9rem;
}

.home-stats li {
  padding: 0.15rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel);
}

.browse-section {
  margin-top: 2.25rem;
}

.section-heading {
  margin: 0 0 0.75rem;
  font-family: var(--font-display);
  font-size: 1.35rem;
  line-height: 1.25;
}

.browse-list,
.tag-list,
.backlink-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.browse-list {
  display: grid;
  gap: 0.65rem;
}

.browse-item {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  padding: 0.85rem 1rem;
}

.browse-link {
  display: inline-block;
  min-height: 28px;
  font-weight: 700;
  font-size: 1.05rem;
  color: var(--text);
  text-decoration: none;
}

.browse-link:hover {
  color: var(--link);
  text-decoration: underline;
}

.browse-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem 0.55rem;
  margin-top: 0.3rem;
  color: var(--muted);
  font-size: 0.85rem;
}

.browse-desc {
  margin: 0.4rem 0 0;
  color: var(--muted);
  font-size: 0.95rem;
}

.format-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.1rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel-alt);
  color: var(--muted);
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.tag-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.tag-chip,
.tag-link {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 0.1rem 0.6rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel-alt);
  color: var(--text);
  font-size: 0.85rem;
  font-weight: 600;
  text-decoration: none;
}

a.tag-chip:hover,
a.tag-link:hover {
  border-color: var(--accent);
  color: var(--link);
}

.doc-header {
  margin-bottom: 1.75rem;
  padding-bottom: 1.1rem;
  border-bottom: 1px solid var(--border);
}

.doc-title {
  margin: 0 0 0.4rem;
  font-family: var(--font-display);
  font-size: clamp(1.9rem, 3.6vw, 2.7rem);
  line-height: 1.15;
  text-wrap: balance;
}

.doc-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem 0.65rem;
  color: var(--muted);
  font-size: 0.9rem;
}

.doc-description {
  margin: 0.6rem 0 0;
  color: var(--muted);
}

.doc-body {
  max-width: var(--measure);
}

.doc-body > :first-child {
  margin-top: 0;
}

.doc-body h2,
.doc-body h3,
.doc-body h4,
.doc-body h5,
.doc-body h6 {
  margin: 1.75em 0 0.5em;
  font-family: var(--font-display);
  line-height: 1.25;
  scroll-margin-top: 1rem;
}

.doc-body h2 { font-size: 1.5rem; }
.doc-body h3 { font-size: 1.25rem; }
.doc-body h4 { font-size: 1.1rem; }
.doc-body h5,
.doc-body h6 { font-size: 1rem; }

.doc-body p {
  margin: 0 0 1.05em;
  text-wrap: pretty;
}

.doc-body br {
  line-height: 1.4;
}

.doc-body ul,
.doc-body ol {
  margin: 0 0 1.05em;
  padding-left: 1.5rem;
}

.doc-body li {
  margin-bottom: 0.35em;
  scroll-margin-top: 1rem;
}

.doc-body li.task-item {
  list-style: none;
  margin-left: -1.35rem;
}

.doc-body li.task-item input {
  margin-right: 0.45rem;
}

.doc-body blockquote {
  margin: 0 0 1.05em;
  padding: 0.15rem 0 0.15rem 1rem;
  border-left: 3px solid var(--accent);
  color: var(--muted);
}

.doc-body blockquote p:last-child {
  margin-bottom: 0;
}

.doc-body pre {
  margin: 0 0 1.05em;
  padding: 0.85rem 1rem;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--code-bg);
  font-size: 0.86rem;
  line-height: 1.55;
}

.doc-body code {
  font-family: var(--font-code);
  font-size: 0.9em;
}

.doc-body :not(pre) > code {
  padding: 0.1em 0.32em;
  border-radius: 4px;
  background: var(--code-bg);
}

.doc-body hr {
  margin: 1.75em 0;
  border: 0;
  border-top: 1px solid var(--border);
}

.table-wrap {
  margin: 0 0 1.05em;
  overflow-x: auto;
}

.doc-body table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.92rem;
}

.doc-body th,
.doc-body td {
  padding: 0.45rem 0.65rem;
  border: 1px solid var(--border);
  text-align: left;
  vertical-align: top;
}

.doc-body th {
  background: var(--panel-alt);
  font-weight: 700;
}

.doc-body th.align-center,
.doc-body td.align-center { text-align: center; }
.doc-body th.align-right,
.doc-body td.align-right { text-align: right; }

.doc-body img,
.doc-body figure img {
  display: block;
  width: auto;
  max-width: 100%;
  border-radius: var(--radius);
  border: 1px solid var(--border);
}

.doc-body figure {
  margin: 1.25em 0;
}

.doc-body figcaption {
  margin-top: 0.4rem;
  color: var(--muted);
  font-size: 0.88rem;
}

.image-fallback {
  display: inline-block;
  padding: 0.15rem 0.45rem;
  border: 1px dashed var(--border);
  border-radius: 6px;
  color: var(--muted);
  font-size: 0.88rem;
}

.wikilink {
  text-decoration-thickness: 0.1em;
}

.anchor-target {
  display: block;
  height: 0;
  overflow: hidden;
}

.placeholder {
  color: var(--muted);
  font-style: italic;
}

.backlinks {
  margin-top: 2.5rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--border);
  max-width: var(--measure);
}

.backlink-item {
  padding: 0.6rem 0;
  border-bottom: 1px solid var(--border);
}

.backlink-item:last-child {
  border-bottom: 0;
}

.backlink-link {
  font-weight: 700;
}

.backlink-snippet {
  margin: 0.2rem 0 0;
  color: var(--muted);
  font-size: 0.9rem;
}

.search-form {
  display: flex;
  flex-wrap: wrap;
  gap: 0.6rem;
  align-items: end;
  margin: 0 0 1rem;
}

.search-field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  flex: 1 1 18rem;
  min-width: 0;
  font-size: 0.9rem;
  font-weight: 700;
}

.search-input {
  width: 100%;
  min-height: 44px;
  padding: 0.55rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  color: var(--text);
  font: inherit;
  font-size: 1rem;
}

.search-input:focus-visible {
  border-color: var(--focus);
}

.search-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.search-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 1rem;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  background: var(--accent);
  color: var(--bg);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}

.search-button.secondary {
  background: var(--panel);
  color: var(--text);
  border-color: var(--border);
}

.search-status {
  min-height: 1.5em;
  margin: 0 0 0.75rem;
  color: var(--muted);
  font-size: 0.92rem;
}

.search-results {
  display: grid;
  gap: 0.75rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.search-result {
  padding: 0.85rem 1rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
}

.search-result-title {
  display: inline-block;
  min-height: 28px;
  font-weight: 700;
  font-size: 1.05rem;
  color: var(--text);
  text-decoration: none;
}

.search-result-title:hover {
  color: var(--link);
  text-decoration: underline;
}

.search-result-snippet {
  margin: 0.35rem 0 0;
  color: var(--muted);
  font-size: 0.92rem;
}

.search-result-meta {
  margin: 0.35rem 0 0;
  color: var(--muted);
  font-size: 0.8rem;
}

.search-empty {
  color: var(--muted);
}

mark {
  padding: 0 0.12em;
  border-radius: 3px;
  background: var(--mark-bg);
  color: var(--mark-text);
}

.noscript-note {
  margin: 1rem 0;
  padding: 0.75rem 1rem;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  color: var(--muted);
}

.not-found {
  padding: 2rem 0;
}

@media (max-width: 640px) {
  body {
    font-size: 1rem;
  }

  .site-header-inner,
  .site-footer-inner,
  .site-main {
    width: min(100% - 1.25rem, 60rem);
  }

  .site-main {
    padding-top: 1.5rem;
  }

  .browse-item,
  .search-result {
    padding: 0.75rem 0.8rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  html {
    scroll-behavior: auto;
  }

  *,
  *::before,
  *::after {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
  }
}

@media print {
  :root {
    --bg: #ffffff;
    --panel: #ffffff;
    --panel-alt: #f4f4f4;
    --text: #111111;
    --muted: #444444;
    --border: #cccccc;
    --code-bg: #f4f4f4;
    --link: #111111;
  }

  body {
    font-size: 11pt;
  }

  .site-header,
  .site-footer,
  .skip-link,
  .backlinks,
  .search-form,
  .search-status {
    display: none !important;
  }

  .site-main {
    width: 100%;
    padding: 0;
  }

  .doc-body a[href^='http']::after {
    content: ' (' attr(href) ')';
    font-size: 0.85em;
  }

  .doc-body pre,
  .doc-body table,
  .doc-body img,
  .browse-item {
    break-inside: avoid;
  }
}
`;

export const SITE_JS = `(function (global) {
  'use strict';

  var WORD_CHAR = (function () {
    try {
      return new RegExp('[\\\\p{L}\\\\p{N}]', 'u');
    } catch (error) {
      return /[A-Za-z0-9]/;
    }
  })();

  function fold(value) {
    var text = value == null ? '' : String(value);
    if (typeof text.normalize === 'function') {
      text = text.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');
    }
    return text.toLowerCase();
  }

  function foldWithMap(value) {
    var text = value == null ? '' : String(value);
    var folded = '';
    var starts = [];
    var ends = [];
    var index = 0;
    while (index < text.length) {
      var code = text.charCodeAt(index);
      var length = 1;
      if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
        var next = text.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) length = 2;
      }
      var ch = text.slice(index, index + length);
      var part = fold(ch);
      for (var i = 0; i < part.length; i += 1) {
        folded += part.charAt(i);
        starts.push(index);
        ends.push(index + length);
      }
      index += length;
    }
    return { folded: folded, starts: starts, ends: ends };
  }

  function isWordCharAt(text, index) {
    if (index < 0 || index >= text.length) return false;
    return WORD_CHAR.test(text.charAt(index));
  }

  function findTerm(folded, term, phrase) {
    if (!term || !folded) return -1;
    var index = 0;
    while (index <= folded.length - term.length) {
      var found = folded.indexOf(term, index);
      if (found < 0) return -1;
      if (phrase || found === 0 || !isWordCharAt(folded, found - 1)) return found;
      index = found + 1;
    }
    return -1;
  }

  function parseQuery(query) {
    var raw = (query == null ? '' : String(query)).trim();
    var tokens = [];
    var pattern = /"([^"]+)"|(\\S+)/g;
    var match;
    while ((match = pattern.exec(raw)) !== null) {
      var phrase = match[1] != null;
      var value = fold(phrase ? match[1] : match[2]).trim();
      if (!value) continue;
      tokens.push({ value: value, phrase: phrase });
    }
    return { raw: raw, tokens: tokens };
  }

  var preparedCache = new WeakMap();

  function prepareEntry(entry) {
    if (preparedCache.has(entry)) return preparedCache.get(entry);
    var chunks = (entry.c || []).map(function (chunk) {
      var mapped = foldWithMap(chunk.t || '');
      return {
        raw: chunk.t || '',
        folded: mapped.folded,
        starts: mapped.starts,
        ends: mapped.ends,
        anchor: chunk.a || '',
        heading: chunk.h || ''
      };
    });
    var title = fold(entry.t || '');
    var tags = fold((entry.g || []).join(' '));
    var desc = fold(entry.d || '');
    var allParts = [title, tags, desc];
    for (var i = 0; i < chunks.length; i += 1) allParts.push(chunks[i].folded);
    var prepared = {
      title: title,
      tags: tags,
      desc: desc,
      chunks: chunks,
      all: allParts.join('\\n')
    };
    preparedCache.set(entry, prepared);
    return prepared;
  }

  function matchTokens(text, tokens) {
    for (var i = 0; i < tokens.length; i += 1) {
      if (findTerm(text, tokens[i].value, tokens[i].phrase) < 0) return false;
    }
    return true;
  }

  function countMatches(text, tokens) {
    var count = 0;
    for (var i = 0; i < tokens.length; i += 1) {
      var index = 0;
      var term = tokens[i].value;
      var phrase = tokens[i].phrase;
      while (index <= text.length - term.length) {
        var found = text.indexOf(term, index);
        if (found < 0) break;
        if (phrase || found === 0 || !isWordCharAt(text, found - 1)) {
          count += 1;
          index = found + Math.max(1, term.length);
        } else {
          index = found + 1;
        }
      }
    }
    return count;
  }

  function collectRanges(text, tokens) {
    var mapped = foldWithMap(text);
    var ranges = [];
    for (var i = 0; i < tokens.length; i += 1) {
      var term = tokens[i].value;
      var phrase = tokens[i].phrase;
      var index = 0;
      while (index <= mapped.folded.length - term.length) {
        var found = mapped.folded.indexOf(term, index);
        if (found < 0) break;
        if (phrase || found === 0 || !isWordCharAt(mapped.folded, found - 1)) {
          var start = mapped.starts[found];
          var end = mapped.ends[found + term.length - 1];
          if (end > start) ranges.push({ start: start, end: end });
          index = found + Math.max(1, term.length);
        } else {
          index = found + 1;
        }
      }
    }
    ranges.sort(function (a, b) {
      return a.start - b.start || b.end - a.end;
    });
    var merged = [];
    for (var r = 0; r < ranges.length; r += 1) {
      var range = ranges[r];
      var last = merged[merged.length - 1];
      if (last && range.start <= last.end) {
        if (range.end > last.end) last.end = range.end;
      } else {
        merged.push({ start: range.start, end: range.end });
      }
    }
    return merged;
  }

  function buildParts(text, tokens) {
    var source = text == null ? '' : String(text);
    if (!source) return [{ t: '', m: false }];
    if (!tokens || tokens.length === 0) return [{ t: source, m: false }];
    var ranges = collectRanges(source, tokens);
    if (ranges.length === 0) return [{ t: source, m: false }];
    var parts = [];
    var cursor = 0;
    for (var i = 0; i < ranges.length; i += 1) {
      if (ranges[i].start > cursor) {
        parts.push({ t: source.slice(cursor, ranges[i].start), m: false });
      }
      parts.push({ t: source.slice(ranges[i].start, ranges[i].end), m: true });
      cursor = ranges[i].end;
    }
    if (cursor < source.length) parts.push({ t: source.slice(cursor), m: false });
    return parts;
  }

  function makeSnippet(raw, tokens) {
    var text = raw == null ? '' : String(raw);
    if (!text) return [{ t: '', m: false }];
    var mapped = foldWithMap(text);
    var first = -1;
    for (var i = 0; i < tokens.length && first < 0; i += 1) {
      var found = findTerm(mapped.folded, tokens[i].value, tokens[i].phrase);
      if (found >= 0) first = mapped.starts[found];
    }
    var start = first < 0 ? 0 : Math.max(0, first - 90);
    var end = first < 0 ? Math.min(text.length, 180) : Math.min(text.length, first + 170);
    if (start > 0) {
      var spaceStart = text.indexOf(' ', start);
      if (spaceStart >= 0 && spaceStart < first) start = spaceStart + 1;
    }
    if (end < text.length) {
      var spaceEnd = text.lastIndexOf(' ', end);
      if (spaceEnd > Math.max(start + 40, first)) end = spaceEnd;
    }
    var windowText = text.slice(start, end);
    var parts = buildParts(windowText, tokens);
    if (start > 0) parts.unshift({ t: '…', m: false });
    if (end < text.length) parts.push({ t: '…', m: false });
    return parts;
  }

  function readIndex() {
    var index = global.GOOSH_SITE_INDEX;
    if (index && typeof index === 'object' && Array.isArray(index.entries)) return index;
    return { version: 1, entries: [] };
  }

  function searchIndex(index, query, limit) {
    var parsed = parseQuery(query);
    var tokens = parsed.tokens;
    var cap = typeof limit === 'number' && limit > 0 ? limit : 40;
    if (tokens.length === 0) {
      return { query: parsed.raw, idle: true, total: 0, results: [] };
    }
    var entries = (index && Array.isArray(index.entries)) ? index.entries : [];
    var matches = [];
    for (var i = 0; i < entries.length; i += 1) {
      var entry = entries[i];
      var prepared = prepareEntry(entry);
      if (!matchTokens(prepared.all, tokens)) continue;
      var score = 0;
      for (var t = 0; t < tokens.length; t += 1) {
        if (findTerm(prepared.title, tokens[t].value, tokens[t].phrase) >= 0) score += 40;
        if (findTerm(prepared.tags, tokens[t].value, tokens[t].phrase) >= 0) score += 18;
        if (findTerm(prepared.desc, tokens[t].value, tokens[t].phrase) >= 0) score += 6;
      }
      var bestIndex = -1;
      var bestMatched = 0;
      var bestOccurrences = 0;
      for (var c = 0; c < prepared.chunks.length; c += 1) {
        var chunk = prepared.chunks[c];
        var matched = 0;
        var occurrences = 0;
        for (var k = 0; k < tokens.length; k += 1) {
          if (findTerm(chunk.folded, tokens[k].value, tokens[k].phrase) >= 0) {
            matched += 1;
            occurrences += countMatches(chunk.folded, [tokens[k]]);
          }
        }
        if (matched > bestMatched || (matched === bestMatched && occurrences > bestOccurrences)) {
          bestIndex = c;
          bestMatched = matched;
          bestOccurrences = occurrences;
        }
      }
      if (bestMatched > 0) score += 8 + Math.min(24, bestMatched * 5) + Math.min(10, bestOccurrences);
      var chunk = bestIndex >= 0 ? prepared.chunks[bestIndex] : null;
      var snippetSource = chunk ? chunk.raw : (entry.d || '');
      var url = entry.u || '';
      if (chunk && chunk.anchor && chunk.anchor.length > 0) {
        url += '#' + chunk.anchor;
      } else if (!chunk && prepared.chunks.length > 0 && bestMatched === 0) {
        url = url;
      }
      matches.push({
        index: i,
        score: score,
        foldedTitle: prepared.title,
        result: {
          url: url,
          title: entry.t || '',
          titleParts: buildParts(entry.t || '', tokens),
          snippetParts: makeSnippet(snippetSource, tokens),
          tags: Array.isArray(entry.g) ? entry.g : [],
          format: entry.k || '',
          heading: chunk && chunk.heading ? chunk.heading : ''
        }
      });
    }
    matches.sort(function (a, b) {
      return b.score - a.score || (a.foldedTitle < b.foldedTitle ? -1 : a.foldedTitle > b.foldedTitle ? 1 : 0) || a.index - b.index;
    });
    return {
      query: parsed.raw,
      idle: false,
      total: matches.length,
      results: matches.slice(0, cap).map(function (item) { return item.result; })
    };
  }

  function appendParts(doc, parent, parts, markTag) {
    for (var i = 0; i < parts.length; i += 1) {
      var part = parts[i];
      if (!part.t) continue;
      if (part.m) {
        var mark = doc.createElement(markTag || 'mark');
        mark.textContent = part.t;
        parent.appendChild(mark);
      } else {
        parent.appendChild(doc.createTextNode(part.t));
      }
    }
  }

  function resultLinks(state) {
    var links = [];
    var items = state.results ? state.results.querySelectorAll('.search-result-title') : [];
    for (var i = 0; i < items.length; i += 1) links.push(items[i]);
    return links;
  }

  function clearResults(state) {
    if (state.results) {
      while (state.results.firstChild) state.results.removeChild(state.results.firstChild);
    }
  }

  function renderSearch(state, response) {
    var doc = state.doc;
    clearResults(state);
    if (!state.results || !state.status) return;
    if (response.idle) {
      state.status.textContent = 'Type a word or phrase to search this site.';
      return;
    }
    if (response.total === 0) {
      state.status.textContent = 'No results for “' + response.query + '”.';
      var empty = doc.createElement('li');
      empty.className = 'search-empty';
      empty.textContent = 'Try fewer words, a different spelling, or browse from the home page.';
      state.results.appendChild(empty);
      return;
    }
    state.status.textContent = response.total + ' result' + (response.total === 1 ? '' : 's') + ' for “' + response.query + '”';
    for (var i = 0; i < response.results.length; i += 1) {
      var result = response.results[i];
      var item = doc.createElement('li');
      item.className = 'search-result';
      var link = doc.createElement('a');
      link.className = 'search-result-title';
      link.href = result.url;
      appendParts(doc, link, result.titleParts);
      item.appendChild(link);
      var snippet = doc.createElement('p');
      snippet.className = 'search-result-snippet';
      appendParts(doc, snippet, result.snippetParts);
      item.appendChild(snippet);
      var metaBits = [];
      if (result.format) metaBits.push(result.format);
      if (result.heading) metaBits.push(result.heading);
      if (result.tags && result.tags.length) metaBits.push(result.tags.join(', '));
      if (metaBits.length) {
        var meta = doc.createElement('p');
        meta.className = 'search-result-meta';
        meta.textContent = metaBits.join(' · ');
        item.appendChild(meta);
      }
      state.results.appendChild(item);
    }
  }

  function readInitialQuery() {
    try {
      var search = global.location && global.location.search ? global.location.search : '';
      var params = new URLSearchParams(search);
      return params.get('q') || '';
    } catch (error) {
      return '';
    }
  }

  function initSearchPage() {
    if (typeof document === 'undefined') return;
    var form = document.querySelector('[data-site-search-form]');
    var input = document.querySelector('[data-site-search-input]');
    var results = document.querySelector('[data-site-search-results]');
    var status = document.querySelector('[data-site-search-status]');
    var clear = document.querySelector('[data-site-search-clear]');
    if (!form || !input || !results || !status) return;
    if (form.getAttribute('data-site-search-bound') === 'true') return;
    form.setAttribute('data-site-search-bound', 'true');
    var state = { doc: document, form: form, input: input, results: results, status: status };

    function run(value) {
      renderSearch(state, searchIndex(readIndex(), value, 40));
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      run(input.value);
    });
    input.addEventListener('input', function () {
      run(input.value);
    });
    if (clear) {
      clear.addEventListener('click', function () {
        input.value = '';
        run('');
        input.focus();
      });
    }
    input.addEventListener('keydown', function (event) {
      if (event.key === 'ArrowDown') {
        var links = resultLinks(state);
        if (links.length > 0) {
          event.preventDefault();
          links[0].focus();
        }
      } else if (event.key === 'Escape') {
        input.value = '';
        run('');
      }
    });
    results.addEventListener('keydown', function (event) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      var links = resultLinks(state);
      var current = links.indexOf(document.activeElement);
      if (current < 0) return;
      event.preventDefault();
      if (event.key === 'ArrowDown') {
        if (current + 1 < links.length) links[current + 1].focus();
      } else if (current === 0) {
        input.focus();
      } else {
        links[current - 1].focus();
      }
    });
    document.addEventListener('keydown', function (event) {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      var target = event.target;
      if (target && target.closest && target.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      input.focus();
    });
    var initial = readInitialQuery();
    if (initial) {
      input.value = initial;
      run(initial);
    } else {
      run('');
    }
  }

  var api = {
    fold: fold,
    parseQuery: parseQuery,
    search: function (query, limit) {
      return searchIndex(readIndex(), query, limit);
    },
    searchIndex: function (index, query, limit) {
      return searchIndex(index, query, limit);
    }
  };
  global.GooshSiteSearch = api;

  if (typeof document !== 'undefined') {
    if (document.querySelector && document.querySelector('[data-site-search-form]')) {
      initSearchPage();
    } else if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initSearchPage);
    } else {
      initSearchPage();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
`;

export const SITE_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#232136"/><path d="M8 7h11a4 4 0 0 1 4 4v14H12a4 4 0 0 0-4 4V7z" fill="#ebbcba"/><path d="M13 12h6M13 16h5" stroke="#232136" stroke-width="2" stroke-linecap="round"/></svg>`;
