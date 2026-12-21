{{flutter_js}}
{{flutter_build_config}}

// Keep every runtime asset same-origin: CanvasKit and fallback fonts never
// leave the device. The custom service worker is registered by goosh_boot.js,
// not through Flutter's deprecated generated worker.
_flutter.loader.load({
  config: {
    canvasKitBaseUrl: "canvaskit/",
    fontFallbackBaseUrl: "fonts/fallback/",
  },
});
