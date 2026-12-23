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
        name: 'Goosh — Private reading room',
        short_name: 'Goosh',
        description:
          'A local-first PDF reading room with reflowed chapters, highlights and device narration.',
        theme_color: '#111214',
        background_color: '#111214',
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
  },
});
