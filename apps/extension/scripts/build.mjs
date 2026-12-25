import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = fileURLToPath(new URL('../dist', import.meta.url));

// 1. Popup, options page, manifest, icons, and shared CSS.
rmSync(dist, { recursive: true, force: true });
await build({
  root,
  configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
  mode: 'production',
});

// 2. Self-contained injectable extractor (classic IIFE, no imports/eval).
await build({
  root,
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  build: {
    target: 'es2022',
    outDir: dist,
    emptyOutDir: false,
    minify: 'esbuild',
    lib: {
      entry: fileURLToPath(new URL('../src/extractor-global.ts', import.meta.url)),
      formats: ['iife'],
      name: 'GooshClipExtractor',
      fileName: () => 'extractor.js',
    },
    rollupOptions: {
      output: {
        extend: false,
      },
    },
  },
});

await import('./verify-dist.mjs');

console.log('Built Goosh Web Clipper into apps/extension/dist');
