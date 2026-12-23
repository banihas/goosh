import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const webRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const publicRoot = join(webRoot, 'public', 'study-runtimes');

function packageDir(name) {
  return dirname(require.resolve(`${name}/package.json`));
}

function copyFiles(sourceDir, destDir, files) {
  mkdirSync(destDir, { recursive: true });
  for (const file of files) {
    const source = join(sourceDir, file);
    if (!existsSync(source)) {
      throw new Error(
        `Missing ${file} in ${sourceDir}. Run pnpm install before building.`,
      );
    }
    cpSync(source, join(destDir, file));
  }
}

rmSync(publicRoot, { recursive: true, force: true });

const pyodideDir = packageDir('pyodide');
copyFiles(pyodideDir, join(publicRoot, 'pyodide'), [
  'pyodide.mjs',
  'pyodide.asm.mjs',
  'pyodide.asm.wasm',
  'python_stdlib.zip',
  'pyodide-lock.json',
]);

const sqlJsDist = dirname(require.resolve('sql.js'));
copyFiles(sqlJsDist, join(publicRoot, 'sql'), [
  'sql-wasm.wasm',
  'sql-wasm-browser.wasm',
]);

console.log('Vendored local study runtimes into public/study-runtimes.');
