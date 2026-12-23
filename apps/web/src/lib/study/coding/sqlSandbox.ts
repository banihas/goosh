import initSqlJs from 'sql.js';
import type { Database, SqlJsStatic, Statement } from 'sql.js';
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

export async function loadSqlEngine(
  locateFile: (file: string) => string,
): Promise<SqlJsStatic> {
  return initSqlJs({ locateFile });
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
