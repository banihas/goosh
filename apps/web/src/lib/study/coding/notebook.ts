import type {
  StudyCodeNotebookRunResult,
  StudyCodeNotebookSession,
} from './protocol';
import type { StudyNotebookCell } from '../../../types';

export function newNotebookCellId(kind: StudyNotebookCell['kind']): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${kind}-${Date.now().toString(36)}-${random}`;
}

export function addNotebookCell(
  cells: StudyNotebookCell[],
  kind: StudyNotebookCell['kind'],
  content = '',
): StudyNotebookCell[] {
  return [...cells, { id: newNotebookCellId(kind), kind, content }];
}

export function removeNotebookCell(
  cells: StudyNotebookCell[],
  id: string,
): StudyNotebookCell[] {
  if (cells.length <= 1) return cells;
  return cells.filter((cell) => cell.id !== id);
}

export function moveNotebookCell(
  cells: StudyNotebookCell[],
  id: string,
  delta: -1 | 1,
): StudyNotebookCell[] {
  const index = cells.findIndex((cell) => cell.id === id);
  if (index < 0) return cells;
  const target = index + delta;
  if (target < 0 || target >= cells.length) return cells;
  const next = [...cells];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function updateNotebookCell(
  cells: StudyNotebookCell[],
  id: string,
  content: string,
): StudyNotebookCell[] {
  return cells.map((cell) => (cell.id === id ? { ...cell, content } : cell));
}

export interface ExecuteNotebookCellsOptions {
  cells: StudyNotebookCell[];
  session: Pick<StudyCodeNotebookSession, 'run'>;
  signal?: AbortSignal;
  onCellStart?: (cell: StudyNotebookCell) => void;
  onCellResult?: (
    cell: StudyNotebookCell,
    result: StudyCodeNotebookRunResult,
  ) => void;
}

/**
 * Runs every code cell top-to-bottom. Markdown cells are skipped. A stale or
 * cancelled run stops before starting the next cell and suppresses late
 * results for the caller that superseded it.
 */
export async function executeNotebookCells(
  options: ExecuteNotebookCellsOptions,
): Promise<void> {
  for (const cell of options.cells) {
    if (cell.kind !== 'code') continue;
    if (options.signal?.aborted) return;
    options.onCellStart?.(cell);
    let result: StudyCodeNotebookRunResult;
    try {
      result = await options.session.run(cell.content, {
        signal: options.signal,
      });
    } catch {
      if (options.signal?.aborted) return;
      result = {
        stdout: '',
        stderr: '',
        error: 'This cell could not run.',
        durationMs: 0,
      };
    }
    if (options.signal?.aborted) return;
    options.onCellResult?.(cell, result);
  }
}
