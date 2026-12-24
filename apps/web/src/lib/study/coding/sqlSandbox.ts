import { Effect } from 'effect';
import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic, Statement } from 'sql.js';
import { failureMessage, OperationFailure } from '../../effect/errors';
import {
  STUDY_SQL_ROW_LIMIT,
  errorMessage,
  normalizeSqlRows,
  sqlRequiresOrdering,
  sqlResultsMatch,
  type SqlResultSet,
} from './protocol';

export interface SqlQueryRun {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
}

export interface SqlCaseRun {
  passed: boolean;
  error?: string;
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
  durationMs: number;
}

export interface SqlScriptRun {
  results: Array<{ columns: string[]; rows: unknown[][]; truncated: boolean }>;
}

export const SQL_PREVIEW_SAMPLE_ROWS = 5;

export interface SqlPreviewColumn {
  name: string;
  type: string;
}

export interface SqlPreviewTable {
  name: string;
  columns: SqlPreviewColumn[];
  rowCount: number;
  sampleRows: unknown[][];
  truncated: boolean;
}

export interface SqlDatabasePreview {
  tables: SqlPreviewTable[];
}

export interface SqlReferenceResult {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
  error?: string;
}

export interface SqlExerciseInspection {
  preview: SqlDatabasePreview;
  expected: SqlReferenceResult;
}

export async function loadSqlEngine(
  locateFile: (file: string) => string,
): Promise<SqlJsStatic> {
  return initSqlJs({ locateFile });
}

/** Effectful wrapper for loading sql.js at the worker/desktop boundary. */
export function loadSqlEngineEffect(
  locateFile: (file: string) => string,
): Effect.Effect<SqlJsStatic, OperationFailure> {
  return Effect.tryPromise({
    try: () => loadSqlEngine(locateFile),
    catch: (cause) =>
      new OperationFailure({ message: failureMessage(cause), cause }),
  });
}

function runSingleQuery(
  db: Database,
  sql: string,
  rowLimit: number,
): SqlQueryRun {
  const trimmed = sql.trim();
  if (!trimmed) throw new Error('Write a SQL query first.');
  let statement: Statement | null = null;
  try {
    statement = db.prepare(trimmed);
    const columns = statement.getColumnNames();
    const rows: unknown[][] = [];
    let truncated = false;
    while (statement.step()) {
      if (rows.length >= rowLimit) {
        truncated = true;
        break;
      }
      rows.push(statement.get() as unknown[]);
    }
    return {
      columns,
      rows: normalizeSqlRows(rows),
      truncated,
    };
  } finally {
    statement?.free();
  }
}

function seededDatabase(SQL: SqlJsStatic, schemaSql: string): Database {
  const db = new SQL.Database();
  const schema = schemaSql.trim();
  if (schema) db.run(schema);
  return db;
}

/**
 * Quotes an SQLite identifier for interpolation into a PRAGMA or SELECT.
 * Every identifier passed here must already come from SQLite's own catalog
 * (`sqlite_master` / `PRAGMA table_info`), never from user input. Embedded
 * double quotes are escaped; empty names and NUL bytes are rejected.
 */
export function quoteSqlIdentifier(identifier: string): string {
  if (typeof identifier !== 'string' || identifier.length === 0) {
    throw new Error('Invalid SQL identifier.');
  }
  if (identifier.includes('\0')) {
    throw new Error('Invalid SQL identifier.');
  }
  return `"${identifier.replace(/"/g, '""')}"`;
}

function sqliteTableNames(db: Database): string[] {
  const result = db.exec(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );
  const rows = (result[0]?.values ?? []) as unknown[][];
  return rows
    .map((row) => (typeof row[0] === 'string' ? row[0] : ''))
    .filter((name) => name.length > 0);
}

function sqliteTableColumns(db: Database, tableName: string): SqlPreviewColumn[] {
  const result = db.exec(`PRAGMA table_info(${quoteSqlIdentifier(tableName)})`);
  const rows = (result[0]?.values ?? []) as unknown[][];
  return rows.map((row) => ({
    name: String(row[1] ?? ''),
    type: String(row[2] ?? ''),
  }));
}

function sqliteRowCount(db: Database, tableName: string): number {
  const result = db.exec(`SELECT COUNT(*) FROM ${quoteSqlIdentifier(tableName)}`);
  const value = result[0]?.values?.[0]?.[0];
  return typeof value === 'number' && Number.isFinite(value) ? value : Number(value) || 0;
}

/**
 * Reads the seeded schema catalog and a small sample from each table. The
 * database is always freshly created from `schemaSql` and closed afterwards.
 * Table and column names come only from SQLite's catalog and are quoted with
 * `quoteSqlIdentifier` before any PRAGMA or SELECT uses them.
 */
export function previewSqlDatabase(
  SQL: SqlJsStatic,
  schemaSql: string,
  options: { sampleRows?: number } = {},
): SqlDatabasePreview {
  const sampleLimit = Math.max(1, Math.floor(options.sampleRows ?? SQL_PREVIEW_SAMPLE_ROWS));
  const db = seededDatabase(SQL, schemaSql);
  try {
    const tables = sqliteTableNames(db).map((name) => {
      const columns = sqliteTableColumns(db, name);
      const rowCount = sqliteRowCount(db, name);
      const sample = runSingleQuery(
        db,
        `SELECT * FROM ${quoteSqlIdentifier(name)} LIMIT ${sampleLimit}`,
        sampleLimit,
      );
      return {
        name,
        columns,
        rowCount,
        sampleRows: sample.rows,
        truncated: rowCount > sample.rows.length,
      };
    });
    return { tables };
  } finally {
    db.close();
  }
}

/**
 * Computes the expected result of a SQL exercise from its reference query on
 * a fresh in-memory copy of the seeded schema. Never throws for query errors;
 * the returned `error` is rendered alongside the exercise.
 */
export function runSqlReference(
  SQL: SqlJsStatic,
  schemaSql: string,
  referenceQuery: string,
  rowLimit = STUDY_SQL_ROW_LIMIT,
): SqlReferenceResult {
  let db: Database | null = null;
  try {
    db = seededDatabase(SQL, schemaSql);
    const run = runSingleQuery(db, referenceQuery, rowLimit);
    if (run.columns.length === 0) {
      throw new Error('The reference query did not return rows.');
    }
    return { columns: run.columns, rows: run.rows, truncated: run.truncated };
  } catch (error) {
    return { columns: [], rows: [], truncated: false, error: errorMessage(error) };
  } finally {
    db?.close();
  }
}

/** Runs both SQL exercise inspection queries against fresh databases. */
export function inspectSqlDatabase(
  SQL: SqlJsStatic,
  input: { schemaSql: string; referenceQuery: string },
): SqlExerciseInspection {
  return {
    preview: previewSqlDatabase(SQL, input.schemaSql),
    expected: runSqlReference(SQL, input.schemaSql, input.referenceQuery),
  };
}

/**
 * Grades a SQL answer against the reference query. Each query gets its own
 * freshly seeded in-memory database; results are compared by
 * `sqlResultsMatch` (multiset unless the reference query has ORDER BY).
 */
export function runSqlTestCase(
  SQL: SqlJsStatic,
  input: {
    schemaSql: string;
    referenceQuery: string;
    userQuery: string;
    rowLimit?: number;
  },
): SqlCaseRun {
  const startedAt = performance.now();
  const rowLimit = input.rowLimit ?? STUDY_SQL_ROW_LIMIT;
  let expected: SqlResultSet;
  try {
    const expectedDb = seededDatabase(SQL, input.schemaSql);
    try {
      const expectedRun = runSingleQuery(expectedDb, input.referenceQuery, rowLimit);
      expected = { columns: expectedRun.columns, rows: expectedRun.rows };
      if (expected.columns.length === 0) {
        throw new Error('The reference query did not return rows.');
      }
    } finally {
      expectedDb.close();
    }
  } catch (error) {
    return {
      passed: false,
      error: `Reference query failed: ${errorMessage(error)}`,
      columns: [],
      rows: [],
      truncated: false,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }

  let actual: SqlQueryRun;
  try {
    const userDb = seededDatabase(SQL, input.schemaSql);
    try {
      actual = runSingleQuery(userDb, input.userQuery, rowLimit);
      if (actual.columns.length === 0) {
        throw new Error('The query did not return rows.');
      }
      if (actual.truncated) {
        throw new Error(
          `The query returned more than ${rowLimit} rows. Return fewer rows.`,
        );
      }
    } finally {
      userDb.close();
    }
  } catch (error) {
    return {
      passed: false,
      error: `SQL error: ${errorMessage(error)}`,
      columns: [],
      rows: [],
      truncated: false,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  }

  const ordered = sqlRequiresOrdering(input.referenceQuery);
  const passed = sqlResultsMatch(actual, expected, ordered);
  return {
    passed,
    columns: actual.columns,
    rows: actual.rows,
    truncated: actual.truncated,
    durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
  };
}

/** Validates a reference SQL query by executing it against its seeded schema. */
export function validateReferenceSql(
  SQL: SqlJsStatic,
  schemaSql: string,
  referenceQuery: string,
): { ok: boolean; error?: string } {
  let db: Database | null = null;
  try {
    db = seededDatabase(SQL, schemaSql);
    const run = runSingleQuery(db, referenceQuery, STUDY_SQL_ROW_LIMIT);
    if (run.columns.length === 0) {
      return { ok: false, error: 'The reference query did not return rows.' };
    }
    if (run.truncated) {
      return {
        ok: false,
        error: `The reference query returned more than ${STUDY_SQL_ROW_LIMIT} rows.`,
      };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  } finally {
    db?.close();
  }
}

export function createSqlSessionDatabase(
  SQL: SqlJsStatic,
  schemaSql: string,
): Database {
  return seededDatabase(SQL, schemaSql);
}

/** Notebook cell: executes one or more statements against the shared database. */
export function runSqlScript(
  db: Database,
  sql: string,
  rowLimit = STUDY_SQL_ROW_LIMIT,
): SqlScriptRun {
  const trimmed = sql.trim();
  if (!trimmed) throw new Error('Write a SQL statement first.');
  const rawResults = db.exec(trimmed);
  const results = rawResults.map((result) => {
    const rows = normalizeSqlRows(result.values as unknown[][]);
    const truncated = rows.length > rowLimit;
    return {
      columns: result.columns,
      rows: truncated ? rows.slice(0, rowLimit) : rows,
      truncated,
    };
  });
  return { results };
}
