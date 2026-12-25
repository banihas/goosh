import type { StaticSite } from './types';
import { bytesToBase64, mediaTypeForPath } from './assets';
import { utf8Bytes } from './sha256';
import { escapeAttr } from './html';

/**
 * Preview transport CSP: identical restriction to the exported CSP, with
 * `data:` added so the in-app sandboxed iframe can load the generated CSS,
 * JS and media from self-contained data URLs. The preview iframe uses
 * `sandbox="allow-scripts"` without `allow-same-origin`, so generated content
 * runs in an opaque origin with no access to the app, its storage or its
 * network origin. Internal page navigation is routed through the small helper
 * script + parent postMessage below instead of real file URLs.
 */
export const PREVIEW_CSP =
  "default-src 'self' data:; img-src 'self' data:; style-src 'self' data:; script-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'";

const PREVIEW_HELPER_JS = `(function () {
  'use strict';
  function currentPage() {
    var meta = document.querySelector('meta[name="goosh-preview-page"]');
    return meta ? meta.getAttribute('content') || 'index.html' : 'index.html';
  }
  function resolvePath(basePath, target) {
    var parts = basePath.split('/');
    parts.pop();
    var segments = target.split('/');
    for (var i = 0; i < segments.length; i += 1) {
      var segment = segments[i];
      if (!segment || segment === '.') continue;
      if (segment === '..') parts.pop();
      else parts.push(segment);
    }
    return parts.join('/');
  }
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var element = event.target;
    while (element && element.tagName !== 'A') element = element.parentElement;
    if (!element || !element.getAttribute) return;
    var href = element.getAttribute('href');
    if (!href || href.charAt(0) === '#') return;
    if (/^(https?:|mailto:|data:|blob:|javascript:)/i.test(href) || href.indexOf('//') === 0) return;
    var hashIndex = href.indexOf('#');
    var target = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
    var hash = hashIndex >= 0 ? href.slice(hashIndex + 1) : '';
    if (!target) return;
    var path = resolvePath(currentPage(), target);
    if (path.charAt(0) === '/') path = path.slice(1);
    event.preventDefault();
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ source: 'goosh-preview', type: 'navigate', path: path, hash: hash }, '*');
    }
  }, true);
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'goosh-preview' || data.type !== 'scroll') return;
    if (!data.hash) return;
    var target = document.getElementById(data.hash);
    if (target && typeof target.scrollIntoView === 'function') target.scrollIntoView();
  });
})();
`;

/** Resolves a relative URL against the exporting file's POSIX path. */
export function resolvePreviewPath(currentPath: string, target: string): string {
  const parts = currentPath.split('/');
  parts.pop();
  for (const segment of target.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') parts.pop();
    else parts.push(segment);
  }
  return parts.join('/');
}

function toDataUrl(
  mediaType: string,
  source: string | Uint8Array,
): string {
  const cleanType = mediaType.replace(/\s+/g, '') || 'application/octet-stream';
  const bytes = typeof source === 'string' ? utf8Bytes(source) : source;
  return `data:${cleanType};base64,${bytesToBase64(bytes)}`;
}

function rewriteHtmlForPreview(
  html: string,
  currentPath: string,
  dataUrls: Map<string, string>,
  helperUrl: string,
): string {
  let output = html.replace(
    /<meta http-equiv="Content-Security-Policy" content="[^"]*">/i,
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(PREVIEW_CSP)}">`,
  );
  output = output.replace(
    /(\b(?:href|src|action)=")([^"]*)(")/gi,
    (whole, prefix: string, raw: string, suffix: string) => {
      const value = raw;
      if (
        !value ||
        value.startsWith('#') ||
        value.startsWith('/') ||
        value.startsWith('//') ||
        /^(https?:|mailto:|data:|blob:|javascript:)/i.test(value)
      ) {
        return whole;
      }
      const hashIndex = value.indexOf('#');
      const targetPart = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
      const fragment = hashIndex >= 0 ? value.slice(hashIndex) : '';
      const resolved = resolvePreviewPath(currentPath, targetPart);
      const dataUrl = dataUrls.get(resolved);
      if (!dataUrl) return whole;
      return `${prefix}${escapeAttr(dataUrl + fragment)}${suffix}`;
    },
  );
  const injected = `<meta name="goosh-preview-page" content="${escapeAttr(currentPath)}">\n<script defer src="${escapeAttr(helperUrl)}"></script>\n`;
  output = output.replace('</head>', `${injected}</head>`);
  return output;
}

export interface StaticSitePreviewSession {
  /** Preview HTML (with self-contained data URLs and helper script) for a page. */
  pageFor(path: string): string;
  /** Root paths of every HTML page in the preview. */
  paths(): string[];
  /** Releases preview maps. Kept for cleanup symmetry with earlier transports. */
  dispose(): void;
}

/**
 * Creates an isolated, offline in-app preview of a built site. Non-HTML files
 * become self-contained data URLs referenced from each page; internal page
 * navigation is routed through a tiny helper script + parent postMessage so
 * relative links work inside a sandboxed opaque-origin iframe.
 */
export function createStaticSitePreview(site: StaticSite): StaticSitePreviewSession {
  const decoder = new TextDecoder();
  const dataUrls = new Map<string, string>();
  for (const [path, bytes] of site.files) {
    if (path.endsWith('.html')) continue;
    const isText =
      path.endsWith('.js') ||
      path.endsWith('.css') ||
      path.endsWith('.svg') ||
      path.endsWith('.json');
    const source = isText ? decoder.decode(bytes) : bytes;
    dataUrls.set(path, toDataUrl(mediaTypeForPath(path), source));
  }

  const helperUrl = toDataUrl('text/javascript', PREVIEW_HELPER_JS);
  const htmlPaths: string[] = [];
  const htmlPages = new Map<string, string>();
  for (const [path, bytes] of site.files) {
    if (!path.endsWith('.html')) continue;
    htmlPaths.push(path);
    htmlPages.set(
      path,
      rewriteHtmlForPreview(decoder.decode(bytes), path, dataUrls, helperUrl),
    );
  }

  return {
    pageFor(path: string): string {
      return (
        htmlPages.get(path) ??
        htmlPages.get('404.html') ??
        '<!doctype html><html><body><p>Page not found.</p></body></html>'
      );
    },
    paths(): string[] {
      return [...htmlPaths];
    },
    dispose(): void {
      dataUrls.clear();
      htmlPages.clear();
    },
  };
}
