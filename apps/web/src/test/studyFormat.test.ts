import { afterEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import { formatCode } from '../lib/study/coding/format';

function setTauriRuntime(enabled: boolean) {
  if (enabled) {
    (globalThis as Record<string, unknown>).window = {
      __TAURI_INTERNALS__: {},
    };
  } else {
    delete (globalThis as Record<string, unknown>).window;
  }
}

afterEach(() => {
  setTauriRuntime(false);
  invokeMock.mockReset();
});

describe('study code formatting', () => {
  it('formats JavaScript and TypeScript with Prettier', async () => {
    expect(await formatCode('javascript', 'const x={a:1};')).toBe(
      'const x = { a: 1 };\n',
    );
    expect(await formatCode('typescript', 'const x:number={a:1};')).toBe(
      'const x: number = { a: 1 };\n',
    );
  });

  it('formats SQLite queries with sql-formatter', async () => {
    const formatted = await formatCode('sql', 'select a,b from t where x=1');
    expect(formatted).toContain('SELECT');
    expect(formatted).toContain('FROM');
    expect(formatted).toContain('\n  a,\n  b');
  });

  it('formats Python with the Ruff WASM formatter', async () => {
    expect(await formatCode('python', 'x=1\nprint( x )\n')).toBe(
      'x = 1\nprint(x)\n',
    );
  });

  it('leaves empty code untouched', async () => {
    expect(await formatCode('javascript', '  ')).toBe('  ');
  });

  it('rejects invalid code and unsupported desktop formatting gracefully', async () => {
    await expect(formatCode('javascript', 'const = ;')).rejects.toThrow();
    await expect(formatCode('go', 'package main')).rejects.toThrow(
      /desktop app only/,
    );
    await expect(formatCode('rust', 'fn main() {}')).rejects.toThrow(
      /desktop app only/,
    );
  });

  it('formats Go and Rust through the native Tauri command on desktop', async () => {
    setTauriRuntime(true);
    invokeMock.mockResolvedValueOnce('package main\n\nfunc main() {}\n');
    expect(await formatCode('go', 'package main\nfunc main(){}')).toBe(
      'package main\n\nfunc main() {}\n',
    );
    expect(invokeMock).toHaveBeenLastCalledWith('coding_format', {
      language: 'go',
      code: 'package main\nfunc main(){}',
    });

    invokeMock.mockResolvedValueOnce('fn main() {}\n');
    expect(await formatCode('rust', 'fn main(){}')).toBe('fn main() {}\n');
    expect(invokeMock).toHaveBeenLastCalledWith('coding_format', {
      language: 'rust',
      code: 'fn main(){}',
    });
  });

  it('surfaces native formatter failures', async () => {
    setTauriRuntime(true);
    invokeMock.mockRejectedValueOnce(new Error('gofmt was not found on your PATH.'));
    await expect(formatCode('go', 'package main')).rejects.toThrow(
      'gofmt was not found on your PATH.',
    );
  });
});
