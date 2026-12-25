import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const packageJson = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'favicon.png',
        'icons/*.png',
        'fonts/*',
        'sample.pdf',
        'ocr/tesseract.min.js',
        'ocr/worker.min.js',
        'ocr/tesseract-core-lstm.wasm.js',
        'ocr/eng.traineddata.gz',
      ],
      manifest: {
        name: 'Goosh — Private knowledge room',
        short_name: 'Goosh',
        description:
          'A local-first knowledge and reading workspace for browser and desktop, with reflowed PDF chapters, Markdown notes, highlights and device narration.',
        theme_color: '#232136',
        background_color: '#232136',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/icons/Icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/Icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icons/Icon-maskable-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: '/icons/Icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
        shortcuts: [
          {
            name: 'Open Library',
            short_name: 'Library',
            url: '/library',
            icons: [{ src: '/icons/Icon-192.png', sizes: '192x192' }],
          },
          {
            name: 'Import a PDF',
            short_name: 'Import',
            url: '/import',
            icons: [{ src: '/icons/Icon-192.png', sizes: '192x192' }],
          },
        ],
      },
      workbox: {
        globPatterns: [
          '**/*.{js,mjs,css,html,png,svg,ico,ttf,woff2,pdf,webmanifest,wasm,gz,zip,json}',
        ],
        // The ONNX Runtime wasm for on-device embeddings is fetched lazily only
        // after explicit semantic opt-in and cached in IndexedDB, not precached.
        globIgnores: ['assets/ort-wasm-*'],
        navigateFallback: '/index.html',
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
      },
    }),
  ],
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      input: {
        main: 'index.html',
        quickCapture: 'quick-capture.html',
      },
    },
  },
});
