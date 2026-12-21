import {
  DEFAULT_TEXT_FILTER,
  type ParagraphLayout,
  type StructuralCategory,
  type TextFilterSettings,
} from '../types';

export const MAX_MARGIN_PERCENT = 45;

export function normalizeTextFilter(
  settings: TextFilterSettings,
): TextFilterSettings {
  const clamp = (value: number) =>
    Number.isFinite(value)
      ? Math.min(MAX_MARGIN_PERCENT, Math.max(0, value))
      : 0;
  return {
    ...settings,
    marginTop: clamp(settings.marginTop),
    marginBottom: clamp(settings.marginBottom),
    marginLeft: clamp(settings.marginLeft),
    marginRight: clamp(settings.marginRight),
  };
}

export function decodeTextFilter(raw: unknown): TextFilterSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_TEXT_FILTER };
  const source = raw as Record<string, unknown>;
  const flag = (key: keyof TextFilterSettings) => source[key] === true;
  const margin = (key: keyof TextFilterSettings) =>
    typeof source[key] === 'number' ? (source[key] as number) : 0;
  return normalizeTextFilter({
    skipRoundBrackets: flag('skipRoundBrackets'),
    skipSquareBrackets: flag('skipSquareBrackets'),
    skipCurlyBrackets: flag('skipCurlyBrackets'),
    skipUrls: flag('skipUrls'),
    skipSuperscriptsSubscripts: flag('skipSuperscriptsSubscripts'),
    skipVerticalText: flag('skipVerticalText'),
    skipHeadersFootersFootnotes: flag('skipHeadersFootersFootnotes'),
    skipFiguresImages: flag('skipFiguresImages'),
    skipFigureCaptions: flag('skipFigureCaptions'),
    skipTablesChartsGraphs: flag('skipTablesChartsGraphs'),
    skipTableChartGraphCaptions: flag('skipTableChartGraphCaptions'),
    skipMathFormulas: flag('skipMathFormulas'),
    marginTop: margin('marginTop'),
    marginBottom: margin('marginBottom'),
    marginLeft: margin('marginLeft'),
    marginRight: margin('marginRight'),
  });
}

export interface TextFilterSummary {
  hasSkipTextFilters: boolean;
  hasAiFilters: boolean;
  hasMargins: boolean;
  isDefault: boolean;
}

export function summarizeTextFilter(
  s: TextFilterSettings,
): TextFilterSummary {
  const hasSkipTextFilters =
    s.skipRoundBrackets ||
    s.skipSquareBrackets ||
    s.skipCurlyBrackets ||
    s.skipUrls ||
    s.skipSuperscriptsSubscripts ||
    s.skipVerticalText;
  const hasAiFilters =
    s.skipHeadersFootersFootnotes ||
    s.skipFiguresImages ||
    s.skipFigureCaptions ||
    s.skipTablesChartsGraphs ||
    s.skipTableChartGraphCaptions ||
    s.skipMathFormulas;
  const hasMargins =
    s.marginTop > 0 || s.marginBottom > 0 || s.marginLeft > 0 || s.marginRight > 0;
  return {
    hasSkipTextFilters,
    hasAiFilters,
    hasMargins,
    isDefault: !hasSkipTextFilters && !hasAiFilters && !hasMargins,
  };
}

export interface FilteredTextRun {
  filteredStart: number;
  filteredEnd: number;
  originalStart: number;
  originalEnd: number;
}

export interface FilteredParagraphText {
  text: string;
  runs: FilteredTextRun[];
}

function runIsGap(run: FilteredTextRun): boolean {
  return run.originalEnd <= run.originalStart;
}

/** Original paragraph ranges for filtered range [filteredStart, filteredEnd). */
export function originalRanges(
  filtered: FilteredParagraphText,
  filteredStart: number,
  filteredEnd: number,
): Array<{ start: number; end: number }> {
  if (filteredEnd <= filteredStart || filtered.runs.length === 0) return [];
  const result: Array<{ start: number; end: number }> = [];
  for (const run of filtered.runs) {
    if (runIsGap(run)) continue;
    const a = Math.max(filteredStart, run.filteredStart);
    const b = Math.min(filteredEnd, run.filteredEnd);
    if (b <= a) continue;
    const origA =
      run.originalStart +
      Math.min(
        Math.max(a - run.filteredStart, 0),
        run.originalEnd - run.originalStart,
      );
    const origB =
      run.originalStart +
      Math.min(
        Math.max(b - run.filteredStart, 0),
        run.originalEnd - run.originalStart,
      );
    if (origB <= origA) continue;
    const last = result[result.length - 1];
    if (last && last.end === origA) {
      last.end = origB;
    } else {
      result.push({ start: origA, end: origB });
    }
  }
  return result;
}

export function originalRange(
  filtered: FilteredParagraphText,
  filteredStart: number,
  filteredEnd: number,
): { start: number; end: number } | null {
  const ranges = originalRanges(filtered, filteredStart, filteredEnd);
  if (ranges.length === 0) return null;
  return { start: ranges[0].start, end: ranges[ranges.length - 1].end };
}

export function filteredOffsetForOriginal(
  filtered: FilteredParagraphText,
  originalOffset: number,
): number | null {
  if (filtered.runs.length === 0) return null;
  for (const run of filtered.runs) {
    if (runIsGap(run)) continue;
    if (
      originalOffset >= run.originalStart &&
      originalOffset < run.originalEnd
    ) {
      return run.filteredStart + (originalOffset - run.originalStart);
    }
  }
  for (const run of filtered.runs) {
    if (runIsGap(run)) continue;
    if (run.originalStart >= originalOffset) return run.filteredStart;
  }
  return null;
}

function hasCategory(
  layout: ParagraphLayout,
  category: StructuralCategory,
): boolean {
  return layout.structural?.includes(category) ?? false;
}

/** AI Filter (PDF) toggles exclude a whole paragraph from narration. */
export function isParagraphExcludedByAiFilters(
  layout: ParagraphLayout,
  settings: TextFilterSettings,
): boolean {
  const structural = layout.structural;
  if (!structural || structural.length === 0) return false;
  const on = (category: StructuralCategory, enabled: boolean) =>
    enabled && hasCategory(layout, category);
  return (
    on('headerFooterFootnote', settings.skipHeadersFootersFootnotes) ||
    on('figureImage', settings.skipFiguresImages) ||
    on('figureCaption', settings.skipFigureCaptions) ||
    on('tableChartGraph', settings.skipTablesChartsGraphs) ||
    on('tableChartGraphCaption', settings.skipTableChartGraphCaptions) ||
    on('mathFormula', settings.skipMathFormulas)
  );
}

function isWhitespace(ch: string): boolean {
  return (
    ch === ' ' ||
    ch === '\n' ||
    ch === '\r' ||
    ch === '\t' ||
    ch === '\u00A0' ||
    ch === '\u2003' ||
    ch === '\u2009'
  );
}

const UNICODE_SUPER_SUB_EXTRA = new Set<number>([
  0x00b2, 0x00b3, 0x00b9, 0x207a, 0x207b, 0x207c, 0x207d, 0x207e, 0x207f,
  0x208a, 0x208b, 0x208c, 0x208d, 0x208e, 0x2090, 0x2091, 0x2092, 0x2093,
  0x2095, 0x2096, 0x2097, 0x2098, 0x2099, 0x209a, 0x209b, 0x209c,
]);

function isUnicodeSuperSubscript(code: number): boolean {
  return (
    (code >= 0x2070 && code <= 0x2079) ||
    (code >= 0x2080 && code <= 0x2089) ||
    UNICODE_SUPER_SUB_EXTRA.has(code)
  );
}

/**
 * Filters one paragraph's text for narration according to settings and its
 * persisted layout. Inline skips, structural exclusions and margins are
 * applied in one deterministic pass. Displayed text is never altered.
 */
export function filterParagraphText(
  text: string,
  layout: ParagraphLayout,
  settings: TextFilterSettings,
): FilteredParagraphText {
  if (text.length === 0) return { text: '', runs: [] };
  if (isParagraphExcludedByAiFilters(layout, settings)) {
    return { text: '', runs: [] };
  }
  const exclusions: Array<{ start: number; end: number }> = [];
  const addRange = (start: number, end: number) => {
    const a = Math.max(0, Math.min(text.length, start));
    const b = Math.max(0, Math.min(text.length, end));
    if (b > a) exclusions.push({ start: a, end: b });
  };

  // Bracket groups: match nested pairs, keep unmatched delimiters safely.
  if (
    settings.skipRoundBrackets ||
    settings.skipSquareBrackets ||
    settings.skipCurlyBrackets
  ) {
    const enabledOpen = new Set<string>();
    if (settings.skipRoundBrackets) enabledOpen.add('(');
    if (settings.skipSquareBrackets) enabledOpen.add('[');
    if (settings.skipCurlyBrackets) enabledOpen.add('{');
    const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
    const closes: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
    const stack: Array<{ open: string; index: number }> = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch in pairs) {
        stack.push({ open: ch, index: i });
      } else if (ch in closes) {
        const wanted = closes[ch];
        let match = -1;
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].open === wanted) {
            match = s;
            break;
          }
        }
        if (match >= 0) {
          const open = stack[match];
          stack.length = match;
          if (enabledOpen.has(open.open)) addRange(open.index, i + 1);
        }
      }
    }
  }

  // URLs: complete http(s)/www URLs without swallowing trailing punctuation.
  if (settings.skipUrls) {
    const urlPattern = /(?:(?:https?:\/\/)|(?:www\.))[^\s<>'()\[\]{}]+/gi;
    for (const match of text.matchAll(urlPattern)) {
      const start = match.index ?? 0;
      let end = start + match[0].length;
      while (end > start && '.,;:!?'.includes(text[end - 1])) end--;
      const candidate = text.slice(start, end);
      const lower = candidate.toLowerCase();
      const hasHost =
        (lower.startsWith('http://') && candidate.length > 7) ||
        (lower.startsWith('https://') && candidate.length > 8) ||
        (lower.startsWith('www.') && candidate.length > 4);
      if (hasHost) addRange(start, end);
    }
  }

  // Superscripts and subscripts from geometry metadata plus Unicode runs.
  if (settings.skipSuperscriptsSubscripts) {
    for (const run of layout.superSubRuns ?? []) addRange(run.start, run.end);
    for (let i = 0; i < text.length; i++) {
      if (isUnicodeSuperSubscript(text.charCodeAt(i))) addRange(i, i + 1);
    }
  }

  // Vertically oriented/rotated text spans.
  if (settings.skipVerticalText) {
    if (layout.vertical) addRange(0, text.length);
    for (const run of layout.verticalRuns ?? []) addRange(run.start, run.end);
  }

  // Custom page margins (percent of page dimension, normalized 0..1).
  if (
    settings.marginTop > 0 ||
    settings.marginBottom > 0 ||
    settings.marginLeft > 0 ||
    settings.marginRight > 0
  ) {
    const innerLeft = settings.marginLeft / 100;
    const innerRight = 1 - settings.marginRight / 100;
    const innerTop = settings.marginTop / 100;
    const innerBottom = 1 - settings.marginBottom / 100;
    const inside = (x: number, y: number) =>
      x >= innerLeft && x <= innerRight && y >= innerTop && y <= innerBottom;
    const spans = layout.spans ?? [];
    if (spans.length > 0) {
      for (const span of spans) {
        const cx = (span.left + span.right) / 2;
        const cy = (span.top + span.bottom) / 2;
        if (!inside(cx, cy)) addRange(span.start, span.end);
      }
    } else if (layout.bounds && layout.bounds.length >= 4) {
      const cx = (layout.bounds[0] + layout.bounds[2]) / 2;
      const cy = (layout.bounds[1] + layout.bounds[3]) / 2;
      if (!inside(cx, cy)) addRange(0, text.length);
    }
  }

  if (exclusions.length === 0) {
    return {
      text,
      runs: [
        {
          filteredStart: 0,
          filteredEnd: text.length,
          originalStart: 0,
          originalEnd: text.length,
        },
      ],
    };
  }

  exclusions.sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const range of exclusions) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      if (range.end > last.end) last.end = range.end;
    } else {
      merged.push({ ...range });
    }
  }

  const chars: string[] = [];
  const charStarts: number[] = [];
  const charEnds: number[] = [];
  let exclusionIndex = 0;
  const isExcluded = (index: number) => {
    while (
      exclusionIndex < merged.length &&
      index >= merged[exclusionIndex].end
    ) {
      exclusionIndex++;
    }
    return (
      exclusionIndex < merged.length &&
      index >= merged[exclusionIndex].start
    );
  };

  for (let i = 0; i < text.length; i++) {
    if (isExcluded(i)) continue;
    const ch = text[i];
    if (isWhitespace(ch)) {
      if (chars.length > 0 && chars[chars.length - 1] !== ' ') {
        chars.push(' ');
        charStarts.push(i);
        charEnds.push(i);
      }
    } else {
      chars.push(ch);
      charStarts.push(i);
      charEnds.push(i + 1);
    }
  }
  while (chars.length > 0 && chars[chars.length - 1] === ' ') {
    chars.pop();
    charStarts.pop();
    charEnds.pop();
  }
  for (let i = 0; i + 1 < chars.length; ) {
    if (chars[i] === ' ' && '.,;:!?)]}%'.includes(chars[i + 1])) {
      chars.splice(i, 1);
      charStarts.splice(i, 1);
      charEnds.splice(i, 1);
    } else {
      i++;
    }
  }

  const filteredText = chars.join('');
  const runs: FilteredTextRun[] = [];
  let index = 0;
  while (index < chars.length) {
    const os = charStarts[index];
    const oe = charEnds[index];
    let end = index + 1;
    if (oe > os) {
      while (
        end < chars.length &&
        charEnds[end] > charStarts[end] &&
        charStarts[end] === charEnds[end - 1]
      ) {
        end++;
      }
    }
    runs.push({
      filteredStart: index,
      filteredEnd: end,
      originalStart: os,
      originalEnd: charEnds[end - 1],
    });
    index = end;
  }
  return { text: filteredText, runs };
}

export function defaultFilter(): TextFilterSettings {
  return { ...DEFAULT_TEXT_FILTER };
}
