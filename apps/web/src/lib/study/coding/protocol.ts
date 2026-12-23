import {
  STUDY_CODING_LANGUAGES,
  type StudyCodingLanguage,
  type StudyCodingQuestion,
  type StudyCodingResult,
  type StudyCodingSqlDetails,
  type StudyCodingTest,
  type StudyCodingTestOutcome,
  type StudyNotebookCell,
} from '../../../types';
import { base64EncodeBytes } from './encoding';

export const STUDY_CODE_TEST_TIMEOUT_MS = 5_000;
export const STUDY_CODE_PREPARE_TIMEOUT_MS = 60_000;
export const STUDY_CODE_OUTPUT_LIMIT = 8_000;
export const STUDY_SQL_ROW_LIMIT = 200;
export const STUDY_CODE_MAX_TESTS = 12;

export interface StudyCodingProgress {
  stage: 'preparing' | 'running-test' | 'finishing';
  language: StudyCodingLanguage;
  message: string;
  testIndex?: number;
  testName?: string;
  hidden?: boolean;
}

export interface StudyCodeRunRequest {
  language: StudyCodingLanguage;
  code: string;
  tests: StudyCodingTest[];
  sql?: StudyCodingSqlDetails;
}

export interface StudyCodeNotebookRunResult {
  stdout: string;
  stderr: string;
  error?: string;
  timedOut?: boolean;
  truncated?: boolean;
  durationMs: number;
  compileError?: string;
  sqlResults?: Array<{
    columns: string[];
    rows: unknown[][];
    truncated?: boolean;
  }>;
}

export interface StudyCodeNotebookSession {
  readonly language: StudyCodingLanguage;
  /** False for Go/Rust, whose cells compile and run independently. */
  readonly sharedNamespace: boolean;
  run(
    code: string,
    options?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<StudyCodeNotebookRunResult>;
  close(): void;
}

export interface StudyCodeRunOptions {
  signal?: AbortSignal;
  onProgress?: (progress: StudyCodingProgress) => void;
  timeoutMs?: number;
}

export interface StudyCodeRunOutcome {
  language: StudyCodingLanguage;
  passed: boolean;
  results: StudyCodingTestOutcome[];
  compileError?: string;
  error?: string;
  cancelled?: boolean;
}

export interface StudyCodeRunner {
  run(
    request: StudyCodeRunRequest,
    options?: StudyCodeRunOptions,
  ): Promise<StudyCodeRunOutcome>;
  createSession(
    language: StudyCodingLanguage,
    options?: { sqlSchema?: string },
  ): StudyCodeNotebookSession;
  dispose(): void;
}

export interface StudyCodeRunPayload {
  language: StudyCodingLanguage;
  code: string;
  tests: Array<{
    id: string;
    name: string;
    hidden: boolean;
    input: string;
    expectedOutput: string;
  }>;
  sql: StudyCodingSqlDetails | null;
}

/**
 * Builds the exact payload allowed to cross into a worker or native runner.
 * It deliberately lists every field so API keys, settings, book metadata and
 * app secrets can never hitch a ride on a code run.
 */
export function buildCodeRunPayload(request: StudyCodeRunRequest): StudyCodeRunPayload {
  return {
    language: request.language,
    code: request.code,
    tests: request.tests.map((test) => ({
      id: test.id,
      name: test.name,
      hidden: test.hidden,
      input: test.input ?? '',
      expectedOutput: test.expectedOutput ?? '',
    })),
    sql: request.sql
      ? {
          schemaSql: request.sql.schemaSql,
          referenceQuery: request.sql.referenceQuery,
        }
      : null,
  };
}

export function truncateOutput(
  text: string,
  limit = STUDY_CODE_OUTPUT_LIMIT,
): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return { text: `${text.slice(0, limit)}\n… output truncated`, truncated: true };
}

export function normalizeProgramOutput(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n+$/g, '');
}

/** Programming-language output comparison: line-ending/trailing-space tolerant. */
export function compareProgramOutput(actual: string, expected: string): boolean {
  return normalizeProgramOutput(actual) === normalizeProgramOutput(expected);
}

export interface SqlResultSet {
  columns: string[];
  rows: unknown[][];
}

function normalizeSqlValue(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { bytes: base64EncodeBytes(value) };
  }
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'bigint') return value.toString();
  return String(value);
}

export function displaySqlValue(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (value instanceof Uint8Array) return `<${value.byteLength} bytes>`;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function normalizeSqlRows(rows: unknown[][]): unknown[][] {
  return rows.map((row) => row.map((value) => normalizeSqlValue(value)));
}

export function sqlRowKey(row: unknown[]): string {
  return JSON.stringify(row.map((value) => normalizeSqlValue(value)));
}

export function normalizeSqlColumns(columns: string[]): string[] {
  return columns.map((column) => column.trim().toLowerCase());
}

/**
 * SQL result rule: compare column names (case-insensitive) and values. Rows are
 * compared as a multiset unless the reference query has a top-level ORDER BY,
 * in which case row order is part of the task and compared directly.
 */
export function sqlRequiresOrdering(sql: string): boolean {
  let depth = 0;
  let stripped = '';
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      index += 1;
      while (index < sql.length) {
        if (sql[index] === quote) {
          if (sql[index + 1] === quote) {
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        index += 1;
      }
      stripped += ' ';
      continue;
    }
    if (char === '-' && sql[index + 1] === '-') {
      while (index < sql.length && sql[index] !== '\n') index += 1;
      stripped += ' ';
      continue;
    }
    if (char === '/' && sql[index + 1] === '*') {
      index += 2;
      while (index < sql.length && !(sql[index] === '*' && sql[index + 1] === '/')) {
        index += 1;
      }
      index = Math.min(sql.length, index + 2);
      stripped += ' ';
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') depth = Math.max(0, depth - 1);
    stripped += depth === 0 ? char : ' ';
    index += 1;
  }
  return /\border\s+by\b/i.test(stripped);
}

export function sqlResultsMatch(
  actual: SqlResultSet,
  expected: SqlResultSet,
  ordered: boolean,
): boolean {
  const actualColumns = normalizeSqlColumns(actual.columns);
  const expectedColumns = normalizeSqlColumns(expected.columns);
  if (actualColumns.length !== expectedColumns.length) return false;
  for (let index = 0; index < actualColumns.length; index += 1) {
    if (actualColumns[index] !== expectedColumns[index]) return false;
  }
  if (actual.rows.length !== expected.rows.length) return false;
  const actualRows = actual.rows.map((row) => sqlRowKey(row));
  const expectedRows = expected.rows.map((row) => sqlRowKey(row));
  if (!ordered) {
    actualRows.sort();
    expectedRows.sort();
  }
  for (let index = 0; index < actualRows.length; index += 1) {
    if (actualRows[index] !== expectedRows[index]) return false;
  }
  return true;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message || error.name;
    return message.length > 600 ? `${message.slice(0, 600)}…` : message;
  }
  const text = typeof error === 'string' ? error : String(error);
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

export function defaultNotebookCells(
  starterCode: string,
): StudyNotebookCell[] {
  return [
    {
      id: 'cell-1',
      kind: 'code',
      content: starterCode,
    },
  ];
}

export function isStudyCodingLanguage(value: unknown): value is StudyCodingLanguage {
  return (
    typeof value === 'string' &&
    (STUDY_CODING_LANGUAGES as string[]).includes(value)
  );
}

export function codingResultFromOutcome(
  question: StudyCodingQuestion,
  outcome: StudyCodeRunOutcome,
  publicOnly: boolean,
  ranAt = Date.now(),
): StudyCodingResult {
  return {
    questionId: question.id,
    language: question.language,
    passed:
      outcome.passed &&
      !outcome.error &&
      !outcome.compileError &&
      outcome.results.length > 0 &&
      outcome.results.every((result) => result.passed),
    ...(outcome.compileError ? { compileError: outcome.compileError } : {}),
    ...(outcome.error ? { error: outcome.error } : {}),
    results: outcome.results,
    ranAt,
    ...(publicOnly ? { publicOnly: true } : {}),
  };
}

export function failedCodingResult(
  question: StudyCodingQuestion,
  message: string,
  ranAt = Date.now(),
): StudyCodingResult {
  return {
    questionId: question.id,
    language: question.language,
    passed: false,
    error: message,
    ranAt,
    results: question.tests.map((test) => ({
      testId: test.id,
      name: test.name,
      hidden: test.hidden,
      passed: false,
      stdout: '',
      stderr: '',
      ...(test.hidden
        ? {}
        : {
            input: test.input ?? '',
            expectedOutput: test.expectedOutput ?? '',
          }),
      error: message,
      durationMs: 0,
    })),
  };
}
