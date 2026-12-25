#!/usr/bin/env node
/**
 * Reproducible Goosh scale benchmark (Phase 9c).
 *
 * Usage (from the repo root or apps/web):
 *   node apps/web/scripts/benchmark-scale.mjs \
 *     --out /path/benchmark.json [--docs 10000] [--enforce]
 *
 * The harness runs locally on a deterministic synthetic corpus with
 * fake-indexeddb and jsdom. It never touches user data or the network.
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
let out = '';
let docs = '10000';
let enforce = false;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--out') {
    out = resolve(process.cwd(), args[i + 1] ?? '');
    i += 1;
  } else if (arg.startsWith('--out=')) {
    out = resolve(process.cwd(), arg.slice('--out='.length));
  } else if (arg === '--docs') {
    docs = args[i + 1] ?? docs;
    i += 1;
  } else if (arg.startsWith('--docs=')) {
    docs = arg.slice('--docs='.length);
  } else if (arg === '--enforce') {
    enforce = true;
  } else if (arg === '--help' || arg === '-h') {
    console.log(
      'Usage: node scripts/benchmark-scale.mjs [--out file.json] [--docs 10000] [--enforce]',
    );
    process.exit(0);
  }
}

const result = spawnSync(
  process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
  [
    'exec',
    'vitest',
    'run',
    '--config',
    'vitest.bench.config.mjs',
    '--reporter',
    'basic',
  ],
  {
    cwd: webRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      GOOSH_BENCH_DOCS: docs,
      GOOSH_BENCH_OUT: out,
      GOOSH_BENCH_ENFORCE: enforce ? '1' : '0',
    },
  },
);
process.exit(result.status ?? 1);
