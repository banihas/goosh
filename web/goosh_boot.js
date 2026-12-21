(function () {
  'use strict';

  function hideSplash() {
    var splash = document.getElementById('goosh-splash');
    if (splash && splash.parentNode) {
      splash.parentNode.removeChild(splash);
    }
    document.documentElement.classList.add('goosh-ready');
  }

  window.addEventListener('flutter-first-frame', hideSplash, { once: true });

  // Flutter's HTML semantics text fields are created without id/name. Give
  // them stable attributes so browser form heuristics and console audits see
  // labelled fields; never overwrite attributes Flutter already provided.
  var fieldCounter = 0;
  var fieldScheduled = false;
  function labelFlutterFields() {
    var fields = document.querySelectorAll(
      'input[data-semantics-role="text-field"], textarea[data-semantics-role="text-field"]'
    );
    for (var i = 0; i < fields.length; i++) {
      var field = fields[i];
      if (!field.id) field.id = 'goosh-semantics-field-' + ++fieldCounter;
      if (!field.name) field.name = field.id;
    }
  }
  function scheduleFieldLabels() {
    if (fieldScheduled) return;
    fieldScheduled = true;
    window.requestAnimationFrame(function () {
      fieldScheduled = false;
      labelFlutterFields();
    });
  }
  try {
    new MutationObserver(scheduleFieldLabels).observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  } catch (_) {}
  labelFlutterFields();

  // Safety net: if the first-frame event was missed because the engine was
  // already mounted, reveal the app instead of leaving the splash on top.
  window.addEventListener(
    'load',
    function () {
      window.setTimeout(function () {
        if (document.querySelector('flutter-view')) hideSplash();
      }, 4000);
    },
    { once: true }
  );

  if (!('serviceWorker' in navigator)) return;

  var base = document.baseURI || window.location.href;
  var swUrl;
  var scopeUrl;
  try {
    swUrl = new URL('sw.js', base).href;
    scopeUrl = new URL('./', base).href;
  } catch (_) {
    return;
  }

  navigator.serviceWorker
    .register(swUrl, { scope: scopeUrl, updateViaCache: 'none' })
    .then(function (registration) {
      var lastUpdateCheck = 0;

      function refreshRegistration() {
        var now = Date.now();
        if (now - lastUpdateCheck < 60000) return;
        lastUpdateCheck = now;
        registration.update().catch(function () {});
      }

      window.addEventListener('online', refreshRegistration);
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') refreshRegistration();
      });

      function warmOfflineAssets() {
        navigator.serviceWorker.ready
          .then(function (ready) {
            var worker = navigator.serviceWorker.controller || ready.active;
            if (worker) {
              worker.postMessage({ type: 'GOOSH_CACHE_OFFLINE_ASSETS' });
            }
          })
          .catch(function () {});
      }

      function scheduleWarmOfflineAssets() {
        var start = function () {
          window.setTimeout(warmOfflineAssets, 1200);
        };
        if ('requestIdleCallback' in window) {
          window.requestIdleCallback(start, { timeout: 4000 });
        } else {
          start();
        }
      }

      if (document.querySelector('flutter-view')) {
        scheduleWarmOfflineAssets();
      } else {
        window.addEventListener('flutter-first-frame', scheduleWarmOfflineAssets, {
          once: true,
        });
      }
    })
    .catch(function () {});
})();
