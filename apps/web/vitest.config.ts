import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

const packageJson = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  resolve: {
    alias: {
      // Vite's `?init` WASM entry only works through Vite's browser pipeline;
      // the Node entry runs the same Ruff formatter core in Vitest.
      '@wasm-fmt/ruff_fmt/vite': '@wasm-fmt/ruff_fmt/node',
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
