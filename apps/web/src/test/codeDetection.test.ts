import { describe, expect, it } from 'vitest';
import {
  codeBlocksContinueAcrossPages,
  findInlineCodeRuns,
  isCommentLine,
  isLikelyCodeBlock,
  isLikelyCodeLine,
  lineScore,
} from '../lib/codeDetection';

describe('code block heuristics', () => {
  it('scores Python definitions and blocks as code', () => {
    const def = 'def greet(name):';
    expect(lineScore(def)).toBeGreaterThanOrEqual(3.5);
    expect(isLikelyCodeLine(def)).toBe(true);
    expect(
      isLikelyCodeBlock([
        { text: 'def greet(name):' },
        { text: '    return f"Hello {name}"', indented: true },
      ]),
    ).toBe(true);
  });

  it('recognizes shell commands and assignments', () => {
    expect(isLikelyCodeLine('git status --short')).toBe(true);
    expect(isLikelyCodeLine('$ pnpm install')).toBe(true);
    expect(isLikelyCodeLine('const total = items.length;')).toBe(true);
    expect(isLikelyCodeLine('total_count = 0')).toBe(true);
  });

  it('keeps ordinary prose and URLs calm', () => {
    const prose =
      'This is an ordinary sentence that should read as prose rather than code.';
    expect(lineScore(prose)).toBeLessThan(2);
    expect(isLikelyCodeLine(prose)).toBe(false);
    expect(isLikelyCodeBlock([{ text: prose }])).toBe(false);
    expect(
      isLikelyCodeBlock([
        { text: 'The quick brown fox jumps over the lazy dog.' },
        { text: 'It was a bright cold day in April, and the clocks were striking.' },
      ]),
    ).toBe(false);
    expect(isLikelyCodeLine('https://example.com/docs')).toBe(false);
  });

  it('recognizes comments without treating them as strong blocks alone', () => {
    expect(isCommentLine('# explain the next step')).toBe(true);
    expect(isCommentLine('// note')).toBe(true);
    expect(isCommentLine('#include <stdio.h>')).toBe(false);
    expect(isLikelyCodeBlock([{ text: '# just a comment' }])).toBe(false);
  });

  it('continues code blocks across pages only when aligned and open', () => {
    expect(
      codeBlocksContinueAcrossPages('def run():\n    value = 1', '    return value', true),
    ).toBe(true);
    expect(
      codeBlocksContinueAcrossPages('value = 1', '    return value', true),
    ).toBe(true);
    expect(
      codeBlocksContinueAcrossPages('value = 1', 'return value', true),
    ).toBe(false);
    expect(
      codeBlocksContinueAcrossPages('value = 1,', 'next_value = 2', true),
    ).toBe(true);
    expect(
      codeBlocksContinueAcrossPages('value = 1,', 'next_value = 2', false),
    ).toBe(false);
  });
});

describe('inline code detection', () => {
  it('finds backticked spans, dotted names, calls, paths and URLs', () => {
    const text =
      'Run `go test ./...`, then call os.path.join(base, "x") or sys.argv and check https://example.com/a.';
    const runs = findInlineCodeRuns(text);
    const slices = runs.map((run) => text.slice(run.start, run.end));
    expect(slices).toContain('go test ./...');
    expect(slices.some((slice) => slice.startsWith('os.path.join'))).toBe(true);
    expect(slices).toContain('sys.argv');
    expect(slices).toContain('https://example.com/a');
  });

  it('does not mark plain snake_case nouns, emails or short prose', () => {
    expect(findInlineCodeRuns('The total_count value is fine here.')).toEqual([]);
    expect(findInlineCodeRuns('Email reader@example.com for details.')).toEqual([]);
    expect(findInlineCodeRuns('Simple prose with no code at all.')).toEqual([]);
  });

  it('marks file paths and filename-with-extension tokens', () => {
    const text = 'Edit src/main.ts and read config.yaml before running.';
    const slices = findInlineCodeRuns(text).map((run) =>
      text.slice(run.start, run.end),
    );
    expect(slices).toContain('src/main.ts');
    expect(slices).toContain('config.yaml');
  });

  it('merges overlapping runs and keeps offsets inside the text', () => {
    const text = 'Call pandas.read_csv(path) at https://pandas.pydata.org/docs.';
    for (const run of findInlineCodeRuns(text)) {
      expect(run.start).toBeGreaterThanOrEqual(0);
      expect(run.end).toBeLessThanOrEqual(text.length);
      expect(run.end).toBeGreaterThan(run.start);
    }
  });
});
