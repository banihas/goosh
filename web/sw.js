'use strict';

// Goosh app-shell service worker.
//
// - Install precaches the boot shell, fonts, the browser's CanvasKit variant,
//   and local storage/worker support from precache_manifest.json (when the
//   build uses --web-content-hash) or the stable filenames of a plain build.
// - Navigations and mutable shell files are network-first so a new deploy is
//   picked up online, with cached fallbacks for offline reloads.
// - Hashed/static assets are cache-first and filled on demand; PDFium is
//   warmed during idle time after the first frame so offline reading works
//   without delaying startup. OCR assets stay lazy: they are fetched and
//   cached only when OCR is first used.
// - No cross-origin requests are intercepted or cached.

var SCOPE = self.registration.scope;
var SHELL_CACHE = 'goosh-shell-v1';

var CORE_FALLBACK = [
  'index.html',
  'flutter_bootstrap.js',
  'manifest.json',
  'version.json',
  'goosh_boot.js',
  'favicon.png',
  'icons/Icon-192.png',
  'icons/Icon-512.png',
  'icons/Icon-maskable-192.png',
  'icons/Icon-maskable-512.png',
  'drift_worker.js',
  'sqlite3.wasm',
  'fonts/fallback/roboto/v32/KFOmCnqEu92Fr1Me4GZLCzYlKw.woff2',
  'main.dart.js',
  'assets/AssetManifest.bin',
  'assets/AssetManifest.bin.json',
  'assets/FontManifest.json',
  'assets/fonts/MaterialIcons-Regular.otf',
  'assets/assets/fonts/AtkinsonHyperlegible-Bold.ttf',
  'assets/assets/fonts/AtkinsonHyperlegible-BoldItalic.ttf',
  'assets/assets/fonts/AtkinsonHyperlegible-Italic.ttf',
  'assets/assets/fonts/AtkinsonHyperlegible-Regular.ttf',
  'assets/assets/fonts/Literata-Italic.ttf',
  'assets/assets/fonts/Literata-Medium.ttf',
  'assets/assets/fonts/Literata-Regular.ttf',
  'assets/assets/fonts/Literata-SemiBold.ttf',
  'assets/assets/fonts/RobotoMono-Regular.ttf',
  'assets/assets/sample.pdf',
];

var OPTIONAL_FALLBACK = [
  'assets/packages/pdfrx/assets/pdfium_client.js',
  'assets/packages/pdfrx/assets/pdfium_worker.js',
  'assets/packages/pdfrx/assets/pdfium.wasm',
];

var MUTABLE_FILES = {
  'index.html': true,
  'flutter_bootstrap.js': true,
  'manifest.json': true,
  'version.json': true,
  'goosh_boot.js': true,
  'drift_worker.js': true,
  'sqlite3.wasm': true,
};

var BYPASS_FILES = {
  'sw.js': true,
  'flutter_service_worker.js': true,
  'precache_manifest.json': true,
};

function urlFor(path) {
  return new URL(path, SCOPE).href;
}

function relativePath(url) {
  var pathname = new URL(url).pathname;
  var scopePath = new URL(SCOPE).pathname;
  if (pathname.indexOf(scopePath) === 0) return pathname.slice(scopePath.length);
  return pathname.replace(/^\/+/, '');
}

function isBlink() {
  // WorkerNavigator has no vendor property; match the browsers that ship
  // Chromium break iterators and use Flutter's smaller chromium CanvasKit.
  var ua = self.navigator.userAgent || '';
  return /Chrome|Chromium|Edg\//.test(ua) && !/CriOS|FxiOS/.test(ua);
}

async function fetchManifest() {
  try {
    var response = await fetch(urlFor('precache_manifest.json'), {
      cache: 'no-store',
    });
    if (!response.ok) return null;
    var data = await response.json();
    if (!data || !Array.isArray(data.entries)) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function selectCore(manifest) {
  var urls = new Set(CORE_FALLBACK);
  var canvaskitDir = isBlink() ? 'canvaskit/chromium/' : 'canvaskit/';
  urls.add(canvaskitDir + 'canvaskit.js');
  urls.add(canvaskitDir + 'canvaskit.wasm');

  if (manifest) {
    manifest.entries.forEach(function (entry) {
      var url = entry && entry.url;
      if (!url) return;
      if (
        /^main\.dart(\.[0-9a-f]+)?\.js$/.test(url) ||
        /^assets\/AssetManifest[^/]*$/.test(url) ||
        /^assets\/FontManifest[^/]*$/.test(url) ||
        /^assets\/(assets\/fonts|fonts)\//.test(url) ||
        /^assets\/assets\/sample(\.[0-9a-f]+)?\.pdf$/.test(url) ||
        /^assets\/(shaders|packages\/material_ui\/shaders)\//.test(url)
      ) {
        urls.add(url);
      }
    });
    // Remove stable names that do not exist in a content-hashed build.
    urls.delete('main.dart.js');
    urls.delete('assets/FontManifest.json');
    urls.delete('assets/assets/sample.pdf');
    urls.delete('assets/fonts/MaterialIcons-Regular.otf');
    [
      'AtkinsonHyperlegible-Bold.ttf',
      'AtkinsonHyperlegible-BoldItalic.ttf',
      'AtkinsonHyperlegible-Italic.ttf',
      'AtkinsonHyperlegible-Regular.ttf',
      'Literata-Italic.ttf',
      'Literata-Medium.ttf',
      'Literata-Regular.ttf',
      'Literata-SemiBold.ttf',
      'RobotoMono-Regular.ttf',
    ].forEach(function (font) {
      urls.delete('assets/assets/fonts/' + font);
    });
    urls.delete('assets/AssetManifest.bin');
    urls.delete('assets/AssetManifest.bin.json');
  }
  return Array.from(urls);
}

function selectOptional(manifest) {
  if (!manifest) return OPTIONAL_FALLBACK.slice();
  var urls = [];
  manifest.entries.forEach(function (entry) {
    var url = entry && entry.url;
    if (!url) return;
    if (/^assets\/packages\/pdfrx\/assets\//.test(url)) urls.push(url);
  });
  return urls.length ? urls : OPTIONAL_FALLBACK.slice();
}

async function cacheUrls(cache, urls) {
  await Promise.allSettled(
    urls.map(async function (url) {
      var fullUrl = urlFor(url);
      try {
        var response = await fetch(fullUrl, { cache: 'no-cache' });
        if (response && response.ok && response.type === 'basic') {
          await cache.put(fullUrl, response);
        }
      } catch (_) {}
    })
  );
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    (async function () {
      var manifest = await fetchManifest();
      var core = selectCore(manifest);
      var cache = await caches.open(SHELL_CACHE);

      if (manifest) {
        var kept = new Set(core.map(urlFor));
        manifest.entries.forEach(function (entry) {
          if (entry && entry.url) kept.add(urlFor(entry.url));
        });
        var keys = await cache.keys();
        await Promise.all(
          keys.map(function (request) {
            if (kept.has(request.url)) return undefined;
            return cache.delete(request);
          })
        );
      }

      await cacheUrls(cache, core);
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    (async function () {
      var names = await caches.keys();
      await Promise.all(
        names
          .filter(function (name) {
            return name.indexOf('goosh-') === 0 && name !== SHELL_CACHE;
          })
          .map(function (name) {
            return caches.delete(name);
          })
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', function (event) {
  var data = event.data;
  if (!data || data.type !== 'GOOSH_CACHE_OFFLINE_ASSETS') return;
  event.waitUntil(
    (async function () {
      var manifest = await fetchManifest();
      var cache = await caches.open(SHELL_CACHE);
      var optional = selectOptional(manifest);
      var missing = [];
      for (var i = 0; i < optional.length; i++) {
        var fullUrl = urlFor(optional[i]);
        var hit = await cache.match(fullUrl);
        if (!hit) missing.push(optional[i]);
      }
      if (missing.length) await cacheUrls(cache, missing);
    })()
  );
});

async function networkFirstNavigation(request) {
  var cache = await caches.open(SHELL_CACHE);
  var indexUrl = urlFor('index.html');
  try {
    var response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      await cache.put(indexUrl, response.clone());
    }
    return response;
  } catch (_) {
    var cached = (await cache.match(indexUrl)) || (await cache.match(request));
    if (cached) return cached;
    return new Response(
      'Goosh is offline and the app shell has not been cached yet.',
      {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      }
    );
  }
}

async function networkFirst(request) {
  var cache = await caches.open(SHELL_CACHE);
  try {
    var response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    var cached = await cache.match(request);
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request) {
  var cache = await caches.open(SHELL_CACHE);
  var cached = await cache.match(request);
  if (cached) return cached;
  var response = await fetch(request);
  if (
    response &&
    response.ok &&
    response.status === 200 &&
    response.type === 'basic'
  ) {
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;

  var url;
  try {
    url = new URL(request.url);
  } catch (_) {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (request.headers.has('range')) return;

  var relative = relativePath(request.url);

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  if (BYPASS_FILES[relative]) return;
  if (relative === '' || MUTABLE_FILES[relative]) {
    event.respondWith(
      networkFirst(request).catch(function () {
        return new Response('', { status: 504, statusText: 'Offline' });
      })
    );
    return;
  }
  event.respondWith(
    cacheFirst(request).catch(function () {
      return new Response('', { status: 504, statusText: 'Offline' });
    })
  );
});
