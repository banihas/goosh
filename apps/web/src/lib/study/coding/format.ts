import { Effect } from 'effect';
import { invoke } from '@tauri-apps/api/core';
import type * as RuffVite from '@wasm-fmt/ruff_fmt/vite';
import type { Plugin as PrettierPlugin } from 'prettier';
import type { StudyCodingLanguage } from '../../../types';
import { failureMessage, FormatFailure } from '../../effect/errors';
import { runEffect } from '../../effect/runtime';
import { isTauriRuntime } from '../../platform';
import { errorMessage } from './protocol';

// Formatters are dynamically imported so their bundles (and the Ruff WASM)
// stay out of the main bundle and load only when someone presses Format.
type RuffModule = typeof RuffVite;

let ruffModule: Promise<RuffModule> | null = null;

function loadRuff(): Effect.Effect<RuffModule, FormatFailure> {
  return Effect.gen(function* () {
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
    const pending = ruffModule;
    return yield* Effect.tryPromise({
      try: () => pending,
      catch: (cause) =>
        new FormatFailure({ message: failureMessage(cause), cause }),
    });
  });
}

function formatWithPrettier(
  language: 'javascript' | 'typescript',
  code: string,
): Effect.Effect<string, FormatFailure> {
  return Effect.tryPromise({
    try: async () => {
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
      return await prettier.format(code, {
        parser,
        plugins,
        singleQuote: true,
      });
    },
    catch: (cause) =>
      new FormatFailure({ message: failureMessage(cause), cause }),
  });
}

function formatSql(code: string): Effect.Effect<string, FormatFailure> {
  return Effect.tryPromise({
    try: async () => {
      // Lazy by design: sql-formatter carries every dialect and is only used here.
      const formatter = await import('sql-formatter');
      return formatter.format(code, {
        language: 'sqlite',
        keywordCase: 'upper',
      });
    },
    catch: (cause) =>
      new FormatFailure({ message: failureMessage(cause), cause }),
  });
}

function formatPython(code: string): Effect.Effect<string, FormatFailure> {
  return Effect.gen(function* () {
    const ruff = yield* loadRuff();
    return yield* Effect.try({
      try: () => ruff.format(code, 'main.py'),
      catch: (cause) =>
        new FormatFailure({ message: failureMessage(cause), cause }),
    });
  });
}

function formatNative(
  language: 'go' | 'rust',
  code: string,
): Effect.Effect<string, FormatFailure> {
  if (!isTauriRuntime()) {
    return Effect.fail(
      new FormatFailure({
        message: `${language === 'go' ? 'Go' : 'Rust'} formatting is available in the Goosh desktop app only.`,
      }),
    );
  }
  return Effect.tryPromise({
    try: () => invoke<string>('coding_format', { language, code }),
    catch: (cause) =>
      new FormatFailure({ message: failureMessage(cause), cause }),
  });
}

function formatCodeEffect(
  language: StudyCodingLanguage,
  code: string,
): Effect.Effect<string, FormatFailure> {
  return Effect.gen(function* () {
    if (code.trim().length === 0) return code;
    switch (language) {
      case 'javascript':
      case 'typescript':
        return yield* formatWithPrettier(language, code);
      case 'sql':
        return yield* formatSql(code);
      case 'python':
        return yield* formatPython(code);
      case 'go':
      case 'rust':
        return yield* formatNative(language, code);
      default:
        return yield* Effect.fail(
          new FormatFailure({
            message: 'Formatting is not supported for this language.',
          }),
        );
    }
  });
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
  try {
    return await runEffect(formatCodeEffect(language, code));
  } catch (error) {
    const message = errorMessage(error).trim();
    throw new Error(message || 'Could not format this code.');
  }
}
