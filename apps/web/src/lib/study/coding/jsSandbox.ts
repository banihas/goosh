import { STUDY_CODE_OUTPUT_LIMIT, truncateOutput } from './protocol';

export interface JsSandboxExecutionResult {
  stdout: string;
  stderr: string;
  error?: string;
  truncated: boolean;
  durationMs: number;
}

interface OutputSink {
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  limit: number;
}

function formatArgument(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    const json = JSON.stringify(value);
    return json ?? String(value);
  } catch {
    return String(value);
  }
}

function appendSink(
  sink: OutputSink,
  stream: 'stdout' | 'stderr',
  text: string,
): void {
  const current = sink[stream];
  if (current.length >= sink.limit) {
    if (stream === 'stdout') sink.stdoutTruncated = true;
    else sink.stderrTruncated = true;
    return;
  }
  const remaining = sink.limit - current.length;
  const addition = text.length > remaining ? text.slice(0, remaining) : text;
  sink[stream] = current + addition;
  if (text.length > remaining) {
    if (stream === 'stdout') sink.stdoutTruncated = true;
    else sink.stderrTruncated = true;
  }
}

function createCaptureConsole(getSink: () => OutputSink | null): Console {
  const write =
    (stream: 'stdout' | 'stderr') =>
    (...args: unknown[]) => {
      const sink = getSink();
      if (!sink) return;
      appendSink(sink, stream, `${args.map(formatArgument).join(' ')}\n`);
    };
  return {
    log: write('stdout'),
    info: write('stdout'),
    debug: write('stdout'),
    warn: write('stderr'),
    error: write('stderr'),
    trace: write('stderr'),
    dir: write('stdout'),
    table: write('stdout'),
  } as unknown as Console;
}

function formatThrown(error: unknown): string {
  if (error instanceof Error) {
    const firstStackLine = error.stack?.split('\n')[0]?.trim() ?? '';
    const message = `${error.name}: ${error.message}`;
    return firstStackLine && firstStackLine !== message ? `${message}` : message;
  }
  return String(error);
}

const SAFE_GLOBAL_NAMES = [
  'Math',
  'JSON',
  'Object',
  'Array',
  'String',
  'Number',
  'Boolean',
  'BigInt',
  'Symbol',
  'Date',
  'RegExp',
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'EvalError',
  'URIError',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'Promise',
  'Intl',
  'ArrayBuffer',
  'Uint8Array',
  'Int8Array',
  'Uint16Array',
  'Int16Array',
  'Uint32Array',
  'Int32Array',
  'Float32Array',
  'Float64Array',
  'DataView',
  'TextEncoder',
  'TextDecoder',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'encodeURI',
  'encodeURIComponent',
  'decodeURI',
  'decodeURIComponent',
  'undefined',
  'NaN',
  'Infinity',
] as const;

function safeGlobals(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const source = globalThis as Record<string, unknown>;
  for (const name of SAFE_GLOBAL_NAMES) {
    if (name in source) out[name] = source[name];
  }
  return out;
}

/**
 * Rewrites block-scoped declarations so notebook cells can share one flat
 * namespace. It skips strings and comments; it is intentionally a small
 * lexical helper, not a general parser.
 */
export function relaxBlockScopedDeclarations(code: string): string {
  let out = '';
  let index = 0;
  while (index < code.length) {
    const char = code[index];
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      out += char;
      index += 1;
      while (index < code.length) {
        const next = code[index];
        out += next;
        index += 1;
        if (next === '\\' && index < code.length) {
          out += code[index];
          index += 1;
          continue;
        }
        if (next === quote) break;
      }
      continue;
    }
    if (char === '/' && code[index + 1] === '/') {
      const end = code.indexOf('\n', index);
      const stop = end === -1 ? code.length : end;
      out += code.slice(index, stop);
      index = stop;
      continue;
    }
    if (char === '/' && code[index + 1] === '*') {
      const end = code.indexOf('*/', index + 2);
      const stop = end === -1 ? code.length : end + 2;
      out += code.slice(index, stop);
      index = stop;
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      let end = index + 1;
      while (end < code.length && /[\w$]/.test(code[end])) end += 1;
      const word = code.slice(index, end);
      if (word === 'const' || word === 'let' || word === 'var') {
        index = end;
        // Keep a single space so `let x` never glues two tokens together.
        if (index < code.length && !/\s/.test(code[index])) out += ' ';
        continue;
      }
      out += word;
      index = end;
      continue;
    }
    out += char;
    index += 1;
  }
  const withFunctions = out.replace(
    /(^|[;}\n])(\s*)(async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g,
    (_match, separator: string, space: string, asyncKeyword: string | undefined, name: string) =>
      `${separator}${space}${name} = ${asyncKeyword ? 'async ' : ''}function ${name}(`,
  );
  return withFunctions.replace(
    /(^|[;}\n])(\s*)class\s+([A-Za-z_$][\w$]*)/g,
    (_match, separator: string, space: string, name: string) =>
      `${separator}${space}${name} = class ${name}`,
  );
}

function createWrapperScope(
  consoleObject: Console,
  input: string,
  readStdin: () => string,
): object {
  const target: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  target.console = consoleObject;
  target.print = (...args: unknown[]) => consoleObject.log(...args);
  target.readStdin = readStdin;
  target.input = input;
  const builtins = safeGlobals();
  const proxy: object = new Proxy(target, {
    has: (_object, property) => property !== Symbol.unscopables,
    get: (object, property) => {
      if (property === Symbol.unscopables) return undefined;
      if (property in object) return object[property as string];
      if (property === 'globalThis') {
        return proxy;
      }
      if (typeof property === 'string' && property in builtins) {
        return builtins[property];
      }
      return undefined;
    },
    set: (object, property, value) => {
      if (typeof property === 'string') object[property] = value;
      return true;
    },
    deleteProperty: (object, property) => {
      if (typeof property === 'string') delete object[property];
      return true;
    },
  });
  return proxy;
}

export interface JsSandboxOptions {
  outputLimit?: number;
}

export interface JsSandbox {
  runFresh(code: string, stdin?: string): JsSandboxExecutionResult;
  runSession(code: string, stdin?: string): JsSandboxExecutionResult;
  resetSession(): void;
}

/**
 * Local, cooperative JavaScript sandbox. User code runs inside a `with` scope
 * backed by a proxy whose only outward references are safe language built-ins;
 * network and storage globals resolve to undefined. It is a learning aid, not
 * an adversarial boundary: in the app it runs inside a disposable Web Worker.
 */
export function createJsSandbox(options: JsSandboxOptions = {}): JsSandbox {
  const outputLimit = options.outputLimit ?? STUDY_CODE_OUTPUT_LIMIT;
  let activeSink: OutputSink | null = null;
  let activeStdin = '';
  const captureConsole = createCaptureConsole(() => activeSink);
  let sessionProxy: object | null = null;

  const execute = (code: string, stdin: string, scope: object): JsSandboxExecutionResult => {
    const startedAt = performance.now();
    const sink: OutputSink = {
      stdout: '',
      stderr: '',
      stdoutTruncated: false,
      stderrTruncated: false,
      limit: outputLimit,
    };
    activeSink = sink;
    activeStdin = stdin;
    let error: string | undefined;
    try {
      const runner = new Function('__gooshScope', `with (__gooshScope) {\n${code}\n}`) as (
        scope: object,
      ) => unknown;
      runner.call(scope, scope);
    } catch (caught) {
      error = formatThrown(caught);
    } finally {
      activeSink = null;
    }
    const stdout = truncateOutput(sink.stdout, outputLimit);
    const stderr = truncateOutput(sink.stderr, outputLimit);
    return {
      stdout: stdout.text,
      stderr: stderr.text,
      ...(error ? { error: truncateOutput(error, 600).text } : {}),
      truncated:
        sink.stdoutTruncated ||
        sink.stderrTruncated ||
        stdout.truncated ||
        stderr.truncated,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  };

  return {
    runFresh(code, stdin = '') {
      const scope = createWrapperScope(captureConsole, stdin, () => activeStdin);
      return execute(code, stdin, scope);
    },
    runSession(code, stdin = '') {
      if (!sessionProxy) {
        sessionProxy = createWrapperScope(captureConsole, '', () => activeStdin);
      }
      const transformed = relaxBlockScopedDeclarations(code);
      return execute(transformed, stdin, sessionProxy);
    },
    resetSession() {
      sessionProxy = null;
    },
  };
}

export async function transpileTypeScript(source: string): Promise<string> {
  const typescript = await import('typescript');
  const result = typescript.transpileModule(source, {
    fileName: 'solution.ts',
    reportDiagnostics: true,
    compilerOptions: {
      target: typescript.ScriptTarget.ES2020,
      module: typescript.ModuleKind.None,
      strict: false,
      removeComments: false,
      sourceMap: false,
    },
  });
  const errorDiagnostic = (result.diagnostics ?? []).find(
    (diagnostic) => diagnostic.category === typescript.DiagnosticCategory.Error,
  );
  if (errorDiagnostic) {
    const message = typescript.flattenDiagnosticMessageText(
      errorDiagnostic.messageText,
      '\n',
    );
    throw new Error(`TypeScript could not compile this code: ${message}`);
  }
  return result.outputText;
}
