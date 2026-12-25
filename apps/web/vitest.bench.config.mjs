import { defineConfig } from 'vitest/config';

// Dedicated config for the manual 10k-document scale benchmark. The regular
// `pnpm test` run only collects `*.test.{ts,tsx}` and stays CI-fast.
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify('benchmark'),
  },
  test: {
    environment: 'jsdom',
    include: ['src/bench/**/*.bench.ts'],
    testTimeout: 900_000,
    hookTimeout: 900_000,
    pool: 'forks',
    poolOptions: {
      forks: { singleFork: true },
    },
  },
});
