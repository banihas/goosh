import { invoke } from '@tauri-apps/api/core';
import type * as RuffVite from '@wasm-fmt/ruff_fmt/vite';
import type { Plugin as PrettierPlugin } from 'prettier';
import type { StudyCodingLanguage } from '../../../types';
import { isTauriRuntime } from '../../platform';
import { errorMessage } from './protocol';

// Formatters are dynamically imported so their bundles (and the Ruff WASM)
// stay out of the main bundle and load only when someone presses Format.
type RuffModule = typeof RuffVite;

let ruffModule: Promise<RuffModule> | null = null;

async function loadRuff(): Promise<RuffModule> {
  if (!ruffModule) {
    ruffModule = import('@wasm-fmt/ruff_fmt/vite')
      .then(async (module) => {
        // The Vite entry initializes the WASM module via its default export;
        // the Node entry used by Vitest is ready on import.
        if (typeof module.default === 'function') await module.default();
        return module;
      })
      .catch((error) => {
        ruffModule = null;
        throw error;
      });
  }
  return ruffModule;
}

async function formatWithPrettier(
  language: 'javascript' | 'typescript',
  code: string,
): Promise<string> {
  // Lazy by design: Prettier plugins are large and only needed on Format.
  const [prettier, estree] = await Promise.all([
    import('prettier/standalone'),
    import('prettier/plugins/estree'),
  ]);
  const plugins: PrettierPlugin[] = [estree];
  let parser: 'babel' | 'typescript' = 'babel';
  if (language === 'typescript') {
    const typescript = await import('prettier/plugins/typescript');
    plugins.push(typescript);
    parser = 'typescript';
  } else {
    const babel = await import('prettier/plugins/babel');
    plugins.push(babel);
  }
  return prettier.format(code, {
    parser,
    plugins,
    singleQuote: true,
  });
}

async function formatSql(code: string): Promise<string> {
  // Lazy by design: sql-formatter carries every dialect and is only used here.
  const formatter = await import('sql-formatter');
  return formatter.format(code, {
    language: 'sqlite',
    keywordCase: 'upper',
  });
}

async function formatPython(code: string): Promise<string> {
  const ruff = await loadRuff();
  return ruff.format(code, 'main.py');
}

async function formatNative(
  language: 'go' | 'rust',
  code: string,
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error(
      `${language === 'go' ? 'Go' : 'Rust'} formatting is available in the Goosh desktop app only.`,
    );
  }
  return invoke<string>('coding_format', { language, code });
}

/**
 * Formats code for one of the study languages. Heavy formatters (Prettier,
 * sql-formatter, Ruff WASM) load lazily so they stay out of the main bundle.
 * Go and Rust are formatted by the desktop app's native toolchain commands.
 * Rejects with a user-readable error when a formatter is unavailable or the
 * code cannot be parsed; the caller leaves the editor unchanged.
 */
export async function formatCode(
  language: StudyCodingLanguage,
  code: string,
): Promise<string> {
  if (code.trim().length === 0) return code;
  try {
    switch (language) {
      case 'javascript':
      case 'typescript':
        return await formatWithPrettier(language, code);
      case 'sql':
        return await formatSql(code);
      case 'python':
        return await formatPython(code);
      case 'go':
      case 'rust':
        return await formatNative(language, code);
      default:
        throw new Error('Formatting is not supported for this language.');
    }
  } catch (error) {
    const message = errorMessage(error).trim();
    throw new Error(message || 'Could not format this code.');
  }
}
