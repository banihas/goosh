import type { Figure, ReaderSettings, StoredChapter } from '../types';

export type ReaderEntry =
  | { type: 'paragraph'; paragraph: StoredChapter['paragraphs'][number] }
  | { type: 'figure'; figure: Figure };

export function buildChapterEntries(
  chapter: StoredChapter,
  figures: Figure[],
): ReaderEntry[] {
  const chapterFigures = figures
    .filter((figure) => figure.chapterId === chapter.id)
    .sort((a, b) => a.orderIndex - b.orderIndex);
  const byBefore = new Map<string, Figure[]>();
  const unplaced: Figure[] = [];
  const paragraphIds = new Set(chapter.paragraphs.map((p) => p.id));

  for (const figure of chapterFigures) {
    let targetId = figure.beforeParagraphId;
    if (!targetId || !paragraphIds.has(targetId)) {
      const firstOnPage = chapter.paragraphs.find(
        (p) => p.sourcePage === figure.sourcePage,
      );
      targetId = firstOnPage?.id ?? chapter.paragraphs[0]?.id ?? null;
    }
    if (targetId) {
      const list = byBefore.get(targetId) ?? [];
      list.push(figure);
      byBefore.set(targetId, list);
    } else {
      unplaced.push(figure);
    }
  }

  const entries: ReaderEntry[] = [];
  for (const figure of unplaced) entries.push({ type: 'figure', figure });
  for (const paragraph of chapter.paragraphs) {
    for (const figure of byBefore.get(paragraph.id) ?? []) {
      entries.push({ type: 'figure', figure });
    }
    entries.push({ type: 'paragraph', paragraph });
  }
  return entries;
}

export function computeLinesPerPage(
  settings: Pick<ReaderSettings, 'fontSize' | 'lineHeight'>,
): number {
  const base = 30;
  return Math.max(
    14,
    Math.round(base * (19 / settings.fontSize) * (1.65 / settings.lineHeight)),
  );
}

export function estimateEntryLines(
  entry: ReaderEntry,
  settings: Pick<ReaderSettings, 'fontSize' | 'lineHeight' | 'measure'>,
): number {
  if (entry.type === 'figure') return 11;
  const paragraph = entry.paragraph;
  const charsPerLine = Math.max(20, settings.measure * 0.9);
  if (paragraph.kind === 'code') {
    const lines = paragraph.text.split('\n');
    return (
      lines.reduce(
        (sum, line) =>
          sum +
          Math.max(
            1,
            Math.ceil(line.length / Math.max(20, charsPerLine * 0.72)),
          ),
        0,
      ) + 1.5
    );
  }
  const lines = Math.max(1, Math.ceil(paragraph.text.length / charsPerLine));
  if (paragraph.kind === 'heading') {
    return Math.max(2, Math.ceil(paragraph.text.length / (charsPerLine * 0.8))) + 1.2;
  }
  return lines + 0.9;
}

export function paginateEntries(
  entries: ReaderEntry[],
  settings: Pick<ReaderSettings, 'fontSize' | 'lineHeight' | 'measure'>,
  linesPerPage: number,
): ReaderEntry[][] {
  if (entries.length === 0) return [[]];
  const pages: ReaderEntry[][] = [];
  let current: ReaderEntry[] = [];
  let used = 0;
  for (const entry of entries) {
    const cost = estimateEntryLines(entry, settings);
    if (current.length > 0 && used + cost > linesPerPage) {
      pages.push(current);
      current = [];
      used = 0;
    }
    current.push(entry);
    used += cost;
  }
  if (current.length > 0) pages.push(current);
  return pages.length > 0 ? pages : [[]];
}

export function pageContainsParagraph(
  page: ReaderEntry[],
  paragraphId: string,
): boolean {
  return page.some(
    (entry) =>
      entry.type === 'paragraph' && entry.paragraph.id === paragraphId,
  );
}
