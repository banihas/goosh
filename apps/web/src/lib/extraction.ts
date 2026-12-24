import {
  findInlineCodeRuns,
  isCommentLine,
  isLikelyCodeBlock,
  isLikelyCodeLine,
  lineScore,
  type CodeLineInfo,
} from './codeDetection';
import type {
  LayoutRunFlag,
  LayoutSpan,
  Paragraph,
  ParagraphKind,
  ParagraphLayout,
  StoredChapter,
  StructuralCategory,
  TocEntry,
} from '../types';

/** One word-like fragment in upright page coordinates (origin top-left). */
export interface TextFragment {
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  fontSize: number;
  vertical?: boolean;
  mono?: boolean;
  bold?: boolean;
  script?: 'sup' | 'sub' | null;
}

export interface LayoutLine {
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  height: number;
  fontSize: number;
  column: 0 | 1;
  vertical: boolean;
  mono: boolean;
  bold: boolean;
  wideGaps: number;
  superSubRuns: LayoutRunFlag[];
  verticalRuns: LayoutRunFlag[];
}

export interface ExtractedBlock {
  kind: ParagraphKind;
  text: string;
  sourcePage: number;
  layout: ParagraphLayout;
  fontSize: number;
  wideGapLines: number;
  lineCount: number;
  column: number;
  vertical: boolean;
  leadingSuperSub: boolean;
  bounds: [number, number, number, number];
}

export interface OutlineItem {
  title: string;
  depth: number;
  page: number;
}

const LIST_PATTERN = /^(?:\u2022|\u25AA|\u25E6|\u2023|\*|-|\u2013|\d+[.)])\s+/;
const CAPTION_PATTERN =
  /^(?:figure|fig\.?|table|chart|graph)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)\b/i;
const PAGE_NUMBER_PATTERN = /^(?:page\s*)?(?:\d{1,4}|[ivxlcdm]{1,7})\.?$/i;

export function isCaptionText(text: string): boolean {
  return CAPTION_PATTERN.test(text.trim());
}

export function normalizeRunningText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Normalizes a glyph bounding box height by letter coverage (same heuristic
 * as Flutter's TextLayout.estimatedFontSize). */
export function estimatedFontSize(line: {
  text: string;
  height: number;
  fontSize?: number;
}): number {
  if (line.fontSize && line.fontSize > 0) return line.fontSize;
  if (line.height <= 0) return 0;
  let hasDescender = false;
  let hasAscender = false;
  for (const ch of line.text) {
    if (ch >= 'a' && ch <= 'z') {
      if ('gjpqy'.includes(ch)) {
        hasDescender = true;
        break;
      }
      if ('bdfhklt'.includes(ch)) hasAscender = true;
    } else if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')) {
      hasAscender = true;
    } else if (',;()[]{}'.includes(ch)) {
      hasDescender = true;
    } else if ('!?'.includes(ch)) {
      hasAscender = true;
    }
  }
  const coverage = hasDescender ? 0.93 : hasAscender ? 0.76 : 0.54;
  return line.height / coverage;
}

/** Groups fragments into visual lines (horizontal and vertical runs). */
export function buildLines(
  fragments: TextFragment[],
  pageWidth: number,
  pageHeight: number,
): LayoutLine[] {
  void pageHeight;
  const upright = fragments.filter(
    (f) => f.text.trim().length > 0 && !f.vertical,
  );
  const vertical = fragments.filter(
    (f) => f.text.trim().length > 0 && f.vertical,
  );

  const lines: LayoutLine[] = [];

  const clusters: Array<{
    fragments: TextFragment[];
    minY: number;
    maxY: number;
  }> = [];
  const sorted = [...upright].sort((a, b) => {
    const ay = (a.top + a.bottom) / 2;
    const by = (b.top + b.bottom) / 2;
    return ay !== by ? ay - by : a.left - b.left;
  });
  for (const frag of sorted) {
    const cy = (frag.top + frag.bottom) / 2;
    const height = Math.max(frag.bottom - frag.top, frag.fontSize * 0.5, 1);
    let placed = false;
    for (let i = clusters.length - 1; i >= 0 && i >= clusters.length - 4; i--) {
      const cluster = clusters[i];
      const overlap =
        Math.min(cluster.maxY, frag.bottom) - Math.max(cluster.minY, frag.top);
      const clusterHeight = Math.max(cluster.maxY - cluster.minY, 1);
      if (
        overlap > Math.min(clusterHeight, frag.bottom - frag.top) * 0.45 ||
        Math.abs(cy - (cluster.minY + cluster.maxY) / 2) < height * 0.42
      ) {
        cluster.fragments.push(frag);
        cluster.minY = Math.min(cluster.minY, frag.top);
        cluster.maxY = Math.max(cluster.maxY, frag.bottom);
        placed = true;
        break;
      }
    }
    if (!placed) {
      clusters.push({
        fragments: [frag],
        minY: frag.top,
        maxY: frag.bottom,
      });
    }
  }

  for (const cluster of clusters) {
    const frags = [...cluster.fragments].sort((a, b) => a.left - b.left);
    let text = '';
    const superSubRuns: LayoutRunFlag[] = [];
    let prevRight: number | null = null;
    let prevFont = 0;
    let wideGaps = 0;
    let monoCount = 0;
    let boldCount = 0;
    let maxFont = 0;
    const lineHeight = Math.max(
      1,
      ...frags.map((f) => f.bottom - f.top || f.fontSize),
    );
    for (const frag of frags) {
      const fs = frag.fontSize || lineHeight;
      const clean = frag.text.replace(/\s+/g, ' ').trim();
      if (clean.length === 0) continue;
      maxFont = Math.max(maxFont, fs);
      if (frag.mono) monoCount++;
      if (frag.bold) boldCount++;
      let gap = 0;
      if (prevRight !== null) {
        gap = frag.left - prevRight;
        const threshold = Math.max(0.8, Math.min(fs, prevFont) * 0.14);
        if (gap > threshold) {
          if (!text.endsWith(' ') && !text.endsWith('-')) text += ' ';
          if (gap > Math.max(fs, prevFont) * 1.6) wideGaps++;
        }
      }
      const start = text.length;
      text += clean;
      const end = text.length;
      if (frag.script === 'sup' || frag.script === 'sub') {
        superSubRuns.push({ start, end, kind: frag.script === 'sup' ? 1 : -1 });
      }
      prevRight = frag.right;
      prevFont = fs;
    }
    text = text.trim();
    if (text.length === 0) continue;
    lines.push({
      text,
      left: Math.min(...frags.map((f) => f.left)),
      right: Math.max(...frags.map((f) => f.right)),
      top: Math.min(...frags.map((f) => f.top)),
      bottom: Math.max(...frags.map((f) => f.bottom)),
      height: lineHeight,
      fontSize: maxFont || lineHeight,
      column: 0,
      vertical: false,
      mono: monoCount * 2 >= frags.length && frags.length > 0,
      bold: boldCount * 2 >= frags.length && frags.length > 0,
      wideGaps,
      superSubRuns,
      verticalRuns: [],
    });
  }

  for (const frag of vertical) {
    const text = frag.text.replace(/\s+/g, ' ').trim();
    if (text.length === 0) continue;
    lines.push({
      text,
      left: frag.left,
      right: frag.right,
      top: frag.top,
      bottom: frag.bottom,
      height: Math.max(1, frag.bottom - frag.top),
      fontSize: frag.fontSize || Math.max(1, frag.bottom - frag.top),
      column: 0,
      vertical: true,
      mono: Boolean(frag.mono),
      bold: Boolean(frag.bold),
      wideGaps: 0,
      superSubRuns: [],
      verticalRuns: [{ start: 0, end: text.length, kind: 1 }],
    });
  }

  void pageWidth;
  return orderLinesByColumns(lines, pageWidth);
}

/**
 * Orders lines in reading order, detecting a two-column page layout. Full-width
 * lines split the page into bands; inside each band the left column is read
 * before the right column.
 */
export function orderLinesByColumns(
  lines: LayoutLine[],
  pageWidth: number,
): LayoutLine[] {
  if (pageWidth <= 0 || lines.length < 4) {
    return lines
      .map((line) => ({ ...line, column: 0 as const }))
      .sort((a, b) => (a.top !== b.top ? a.top - b.top : a.left - b.left));
  }
  const upright = lines.filter((l) => !l.vertical);
  const leftCount = upright.filter((l) => l.right <= pageWidth * 0.55).length;
  const rightCount = upright.filter((l) => l.left >= pageWidth * 0.45).length;
  const hasTwoColumns =
    leftCount >= 2 &&
    rightCount >= 2 &&
    leftCount + rightCount >= Math.max(4, Math.floor(upright.length * 0.5));

  if (!hasTwoColumns) {
    return lines
      .map((line) => ({ ...line, column: 0 as const }))
      .sort((a, b) => {
        if (a.vertical !== b.vertical) return a.vertical ? 1 : -1;
        return a.top !== b.top ? a.top - b.top : a.left - b.left;
      });
  }

  const sorted = [...lines].sort((a, b) => {
    if (a.vertical !== b.vertical) return a.vertical ? 1 : -1;
    return a.top !== b.top ? a.top - b.top : a.left - b.left;
  });
  const isFull = (line: LayoutLine) =>
    line.vertical ||
    (line.left < pageWidth * 0.36 && line.right > pageWidth * 0.64);

  const result: LayoutLine[] = [];
  let bandLeft: LayoutLine[] = [];
  let bandRight: LayoutLine[] = [];

  const flushBand = () => {
    bandLeft.sort((a, b) => (a.top !== b.top ? a.top - b.top : a.left - b.left));
    bandRight.sort((a, b) => (a.top !== b.top ? a.top - b.top : a.left - b.left));
    for (const line of bandLeft) result.push({ ...line, column: 0 });
    for (const line of bandRight) result.push({ ...line, column: 1 });
    bandLeft = [];
    bandRight = [];
  };

  for (const line of sorted) {
    if (isFull(line)) {
      flushBand();
      result.push({ ...line, column: 0 });
    } else if (line.left >= pageWidth * 0.45) {
      bandRight.push(line);
    } else {
      bandLeft.push(line);
    }
  }
  flushBand();
  return result;
}

/**
 * Removes running headers/footers: a line in the top/bottom 10% repeated on
 * at least 60% of pages (for 5+ pages), plus standalone page numbers in the
 * extreme bands on any page.
 */
export function removeRunningHeadersFooters(
  linesByPage: Map<number, LayoutLine[]>,
  pageHeights: Map<number, number>,
  pageCount: number,
): Map<number, LayoutLine[]> {
  const inBand = (line: LayoutLine, height: number) =>
    height > 0 && (line.bottom <= height * 0.1 || line.top >= height * 0.9);
  const inExtreme = (line: LayoutLine, height: number) =>
    height > 0 && (line.top <= height * 0.08 || line.bottom >= height * 0.92);

  const counts = new Map<string, Set<number>>();
  for (const [pageNumber, lines] of linesByPage) {
    const height = pageHeights.get(pageNumber) ?? 0;
    for (const line of lines) {
      if (!inBand(line, height)) continue;
      const key = normalizeRunningText(line.text);
      if (key.length === 0) continue;
      let set = counts.get(key);
      if (!set) {
        set = new Set<number>();
        counts.set(key, set);
      }
      set.add(pageNumber);
    }
  }
  const threshold = Math.ceil(pageCount * 0.6);
  const repeated = new Set<string>();
  if (pageCount >= 5) {
    for (const [key, pages] of counts) {
      if (pages.size >= threshold) repeated.add(key);
    }
  }
  const result = new Map<number, LayoutLine[]>();
  for (const [pageNumber, lines] of linesByPage) {
    const height = pageHeights.get(pageNumber) ?? 0;
    result.set(
      pageNumber,
      lines.filter((line) => {
        const trimmed = line.text.trim();
        if (
          inExtreme(line, height) &&
          trimmed.length <= 24 &&
          PAGE_NUMBER_PATTERN.test(trimmed)
        ) {
          return false;
        }
        if (!inBand(line, height)) return true;
        return !repeated.has(normalizeRunningText(trimmed));
      }),
    );
  }
  return result;
}

export function isHeadingLine(
  line: LayoutLine,
  medianFontSize: number,
): boolean {
  if (medianFontSize <= 0) return false;
  const trimmed = line.text.trim();
  if (trimmed.length === 0 || trimmed.length > 120) return false;
  if (trimmed.endsWith('.')) return false;
  if (line.vertical) return false;
  const size = estimatedFontSize(line);
  return size >= 1.22 * medianFontSize;
}

function endsSentence(text: string): boolean {
  let t = text.trimEnd();
  const closers = '"\u201D\u2019\')\u00BB';
  while (t.length > 0 && closers.includes(t[t.length - 1])) {
    t = t.slice(0, -1).trimEnd();
  }
  if (t.length === 0) return false;
  return '.!?\u2026'.includes(t[t.length - 1]);
}

function startsUppercase(text: string): boolean {
  for (const ch of text.trimStart()) {
    if (ch.toLowerCase() === ch.toUpperCase()) continue;
    return ch === ch.toUpperCase();
  }
  return false;
}

function bodyKind(text: string): ParagraphKind {
  const trimmed = text.trimStart();
  if (LIST_PATTERN.test(trimmed)) return 'listItem';
  if ('\u201C"\u2018\u00AB'.includes(trimmed[0] ?? '')) return 'quote';
  return 'body';
}

function isIndentedLine(
  line: LayoutLine,
  minLeftByColumn: Map<number, number>,
): boolean {
  const base = minLeftByColumn.get(line.column) ?? line.left;
  const threshold = Math.max(5, Math.max(line.height, 5) * 0.55);
  return line.left - base > threshold;
}

function isCodeGroupMember(
  line: LayoutLine,
  column: number,
  hasNonComment: boolean,
  medianFontSize: number,
  minLeftByColumn: Map<number, number>,
): boolean {
  if (line.column !== column) return false;
  const text = line.text.trim();
  if (text.length === 0) return false;
  if (isHeadingLine(line, medianFontSize)) return false;
  if (line.mono) return true;
  const indented = isIndentedLine(line, minLeftByColumn);
  if (isLikelyCodeLine(text, indented)) return true;
  if (isCommentLine(text)) return true;
  if (hasNonComment) {
    if (/^[}\]\)]+[;,)]*$/.test(text)) return true;
    const score = lineScore(text, true);
    const continuation = /^[A-Za-z_][\w.[\],()=:+\-*/% ]*$/.test(text);
    if (score >= 1.5 && continuation && !/[.!?]$/.test(text)) return true;
  }
  return false;
}

function buildParagraphsFromLines(
  lines: SequenceLine[],
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
  medianSpacing: number,
): ExtractedBlock[] {
  const blocks: ExtractedBlock[] = [];

  interface ParaState {
    lines: SequenceLine[];
    column: number;
    vertical: boolean;
    mono: boolean;
  }
  let current: ParaState | null = null;

  const flush = () => {
    if (!current) return;
    const group = current.lines;
    const first = group[0];
    let text = '';
    const spans: LayoutSpan[] = [];
    const superSubRuns: LayoutRunFlag[] = [];
    const verticalRuns: LayoutRunFlag[] = [];
    let fontSum = 0;
    let wideGapLines = 0;
    let allVertical = true;
    for (const line of group) {
      if (text.length > 0) text += ' ';
      const start = text.length;
      const trimmed = line.text.trim();
      text += trimmed;
      const end = text.length;
      spans.push({
        start,
        end,
        left: line.left / pageWidth,
        top: line.top / pageHeight,
        right: line.right / pageWidth,
        bottom: line.bottom / pageHeight,
      });
      for (const run of line.superSubRuns) {
        const s = Math.max(0, Math.min(trimmed.length, run.start));
        const e = Math.max(0, Math.min(trimmed.length, run.end));
        if (e > s) superSubRuns.push({ start: start + s, end: start + e, kind: run.kind });
      }
      for (const run of line.verticalRuns) {
        const s = Math.max(0, Math.min(trimmed.length, run.start));
        const e = Math.max(0, Math.min(trimmed.length, run.end));
        if (e > s) verticalRuns.push({ start: start + s, end: start + e, kind: run.kind });
      }
      fontSum += line.fontSize;
      if (line.wideGaps > 0) wideGapLines++;
      allVertical = allVertical && line.vertical;
    }
    const clean = text.trim();
    if (clean.length > 0) {
      const left = Math.min(...group.map((l) => l.left));
      const right = Math.max(...group.map((l) => l.right));
      const top = Math.min(...group.map((l) => l.top));
      const bottom = Math.max(...group.map((l) => l.bottom));
      const kind = allVertical ? 'body' : bodyKind(clean);
      const bounds: [number, number, number, number] = [
        left / pageWidth,
        top / pageHeight,
        right / pageWidth,
        bottom / pageHeight,
      ];
      const inlineRuns =
        kind === 'code' || allVertical
          ? []
          : findInlineCodeRuns(clean).map((r) => ({
              start: r.start,
              end: r.end,
              kind: 1,
            }));
      const layout: ParagraphLayout = {
        bounds,
        spans,
        superSubRuns: superSubRuns.length > 0 ? superSubRuns : undefined,
        verticalRuns: verticalRuns.length > 0 ? verticalRuns : undefined,
        inlineCodeRuns: inlineRuns.length > 0 ? inlineRuns : undefined,
        fontSize: group.length > 0 ? fontSum / group.length : 0,
        wideGapLines,
        lineCount: group.length,
        vertical: allVertical && verticalRuns.length > 0,
      };
      blocks.push({
        kind,
        text: clean,
        sourcePage: pageNumber,
        layout,
        fontSize: group.length > 0 ? fontSum / group.length : 0,
        wideGapLines,
        lineCount: group.length,
        column: first.column,
        vertical: allVertical && verticalRuns.length > 0,
        leadingSuperSub: first.superSubRuns.some((r) => r.start === 0),
        bounds,
      });
    }
    current = null;
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.kind === 'heading' || line.kind === 'code') {
      flush();
      continue;
    }
    if (!current) {
      current = {
        lines: [line],
        column: line.column,
        vertical: line.vertical,
        mono: line.mono,
      };
      continue;
    }
    const prev = current.lines[current.lines.length - 1];
    const columnWidth = (line.column === 0 ? pageWidth * 0.55 : pageWidth * 0.45) || pageWidth;
    const gap = line.top - prev.top;
    const prevShort =
      prev.right - prev.left < Math.max(columnWidth * 0.72, 80) &&
      prev.right < (line.column === 0 ? pageWidth * 0.5 : pageWidth * 0.94) - prev.fontSize * 0.5;
    const bulletStart = LIST_PATTERN.test(line.text.trim());
    const breakParagraph =
      line.column !== current.column ||
      line.vertical !== current.vertical ||
      line.mono !== current.mono ||
      bulletStart ||
      LIST_PATTERN.test(prev.text.trim()) ||
      (medianSpacing > 0 && gap > medianSpacing * 1.38) ||
      (endsSentence(prev.text) && (prevShort || gap > prev.fontSize * 1.4) && startsUppercase(line.text));
    if (breakParagraph) {
      flush();
      current = {
        lines: [line],
        column: line.column,
        vertical: line.vertical,
        mono: line.mono,
      };
    } else {
      // De-hyphenate words broken across lines by merging the continuation
      // into the previous line once; pushing the original line too would
      // duplicate the suffix ("appro-" + "priate" -> "appropriate priate").
      const trimmedNext = line.text.trim();
      if (/[A-Za-z]-$/.test(prev.text) && /^[a-z]/.test(trimmedNext)) {
        prev.text = prev.text.slice(0, -1) + trimmedNext;
        prev.right = Math.max(prev.right, line.right);
        prev.bottom = Math.max(prev.bottom, line.bottom);
        prev.wideGaps += line.wideGaps;
      } else {
        current.lines.push(line);
      }
    }
  }
  flush();
  return blocks;
}

interface SequenceLine extends LayoutLine {
  kind: 'text' | 'heading' | 'code';
  codeGroup?: SequenceLine[];
}

function buildCodeBlock(group: SequenceLine[], pageNumber: number, pageWidth: number, pageHeight: number): ExtractedBlock {
  const first = group[0];
  const referenceLeft = first.left;
  const fontSize =
    group.reduce((sum, l) => sum + l.fontSize, 0) / Math.max(1, group.length) ||
    first.height / 0.8;
  const indentThreshold = Math.max(4, fontSize * 0.5);
  let minPositiveDelta = Infinity;
  for (const line of group) {
    const delta = line.left - referenceLeft;
    if (delta > indentThreshold && delta < minPositiveDelta) minPositiveDelta = delta;
  }
  let text = '';
  const spans: LayoutSpan[] = [];
  let blockLeft = Infinity;
  let blockRight = 0;
  let blockTop = Infinity;
  let blockBottom = 0;
  for (const line of group) {
    const trimmed = line.text.trim();
    if (trimmed.length === 0) continue;
    if (text.length > 0) text += '\n';
    const lineStart = text.length;
    const delta = line.left - referenceLeft;
    let indentSpaces = 0;
    if (delta > indentThreshold && Number.isFinite(minPositiveDelta)) {
      const level = Math.min(10, Math.max(1, Math.round(delta / minPositiveDelta)));
      indentSpaces = level * 4;
    }
    text += ' '.repeat(indentSpaces) + trimmed;
    const lineEnd = text.length;
    spans.push({
      start: lineStart,
      end: lineEnd,
      left: line.left / pageWidth,
      top: line.top / pageHeight,
      right: line.right / pageWidth,
      bottom: line.bottom / pageHeight,
    });
    blockLeft = Math.min(blockLeft, line.left);
    blockRight = Math.max(blockRight, line.right);
    blockTop = Math.min(blockTop, line.top);
    blockBottom = Math.max(blockBottom, line.bottom);
  }
  const bounds: [number, number, number, number] = [
    blockLeft / pageWidth,
    blockTop / pageHeight,
    blockRight / pageWidth,
    blockBottom / pageHeight,
  ];
  return {
    kind: 'code',
    text,
    sourcePage: pageNumber,
    layout: {
      bounds,
      spans,
      fontSize,
      wideGapLines: 0,
      lineCount: group.length,
      vertical: false,
    },
    fontSize,
    wideGapLines: 0,
    lineCount: group.length,
    column: first.column,
    vertical: false,
    leadingSuperSub: false,
    bounds,
  };
}

export interface PageLayoutStats {
  medianFontSize: number;
  medianSpacing: number;
}

function buildHeadingBlock(
  line: LayoutLine,
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
): ExtractedBlock {
  const text = line.text.trim();
  const bounds: [number, number, number, number] = [
    line.left / pageWidth,
    line.top / pageHeight,
    line.right / pageWidth,
    line.bottom / pageHeight,
  ];
  return {
    kind: 'heading',
    text,
    sourcePage: pageNumber,
    layout: {
      bounds,
      spans: [
        {
          start: 0,
          end: text.length,
          left: bounds[0],
          top: bounds[1],
          right: bounds[2],
          bottom: bounds[3],
        },
      ],
      superSubRuns: line.superSubRuns,
      verticalRuns: line.verticalRuns,
      fontSize: line.fontSize,
      wideGapLines: line.wideGaps,
      lineCount: 1,
      vertical: false,
    },
    fontSize: line.fontSize,
    wideGapLines: line.wideGaps,
    lineCount: 1,
    column: line.column,
    vertical: false,
    leadingSuperSub: line.superSubRuns.some((run) => run.start === 0),
    bounds,
  };
}

export function layoutPageBlocks(
  lines: LayoutLine[],
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
  stats: PageLayoutStats,
): ExtractedBlock[] {
  if (lines.length === 0) return [];
  const minLeftByColumn = new Map<number, number>();
  for (const line of lines) {
    if (line.text.trim().length === 0) continue;
    const existing = minLeftByColumn.get(line.column);
    if (existing === undefined || line.left < existing) {
      minLeftByColumn.set(line.column, line.left);
    }
  }

  const sequence: SequenceLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isHeadingLine(line, stats.medianFontSize)) {
      sequence.push({ ...line, kind: 'heading' });
      continue;
    }
    const indented = isIndentedLine(line, minLeftByColumn);
    const codeCandidate =
      line.mono ||
      isLikelyCodeLine(line.text.trim(), indented) ||
      isCommentLine(line.text.trim());
    if (codeCandidate) {
      const group: SequenceLine[] = [];
      let hasNonComment = !isCommentLine(line.text.trim()) && line.mono;
      let cursor = i;
      while (cursor < lines.length) {
        const candidate = lines[cursor];
        if (!isCodeGroupMember(candidate, line.column, hasNonComment, stats.medianFontSize, minLeftByColumn)) {
          break;
        }
        const seqLine: SequenceLine = { ...candidate, kind: 'code' };
        group.push(seqLine);
        if (!isCommentLine(candidate.text.trim())) hasNonComment = true;
        cursor++;
      }
      const blockInfo: CodeLineInfo[] = group.map((g) => ({
        text: g.text,
        indented: isIndentedLine(g, minLeftByColumn),
      }));
      const monoGroup = group.every((g) => g.mono);
      if (group.length > 0 && (monoGroup || isLikelyCodeBlock(blockInfo))) {
        sequence.push({ ...group[0], kind: 'code', codeGroup: group });
        i = cursor - 1;
        continue;
      }
    }
    sequence.push({ ...line, kind: 'text' });
  }

  // Build blocks while handling code markers.
  const blocks: ExtractedBlock[] = [];
  let pendingText: SequenceLine[] = [];
  const flushText = () => {
    if (pendingText.length === 0) return;
    blocks.push(
      ...buildParagraphsFromLines(
        pendingText,
        pageNumber,
        pageWidth,
        pageHeight,
        stats.medianSpacing,
      ),
    );
    pendingText = [];
  };
  for (const line of sequence) {
    if (line.kind === 'code') {
      flushText();
      const group = line.codeGroup ?? [line];
      blocks.push(buildCodeBlock(group, pageNumber, pageWidth, pageHeight));
    } else if (line.kind === 'heading') {
      flushText();
      blocks.push(buildHeadingBlock(line, pageNumber, pageWidth, pageHeight));
    } else {
      pendingText.push(line);
    }
  }
  flushText();
  return blocks;
}

/** Heading font sizes are tracked so chapter fallback can promote top-level
 * headings. */
export function layoutPage(
  rawLines: LayoutLine[],
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
  stats: PageLayoutStats,
): ExtractedBlock[] {
  return layoutPageBlocks(rawLines, pageNumber, pageWidth, pageHeight, stats);
}

/** Computes median font size and line spacing for a whole document. */
export function computeLayoutStats(
  linesByPage: Map<number, LayoutLine[]>,
): PageLayoutStats {
  const fontSizes: number[] = [];
  const spacings: number[] = [];
  for (const lines of linesByPage.values()) {
    for (const line of lines) {
      const size = estimatedFontSize(line);
      if (size > 0) fontSizes.push(size);
    }
    for (let i = 1; i < lines.length; i++) {
      const prev = lines[i - 1];
      const next = lines[i];
      if (prev.column !== next.column) continue;
      const delta = next.top - prev.top;
      if (delta > 0) spacings.push(delta);
    }
  }
  return {
    medianFontSize: median(fontSizes),
    medianSpacing: spacings.length > 0 ? median(spacings) : 0,
  };
}

// ---- Structural classification (AI Filter / PDF) -------------------------

const FIGURE_CAPTION_PATTERN =
  /^(?:figure|fig\.?)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)\b/i;
const TABLE_CAPTION_PATTERN =
  /^(?:table|chart|graph)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)\b/i;
const FOOTNOTE_MARKER_PATTERN = /^(?:\d{1,2}|[*\u2020\u2021\u00A7])\s+\S/;
const MATH_SYMBOL_PATTERN =
  /[=+\u2212\u00D7\u00F7\u00B1\u2213\u2264\u2265\u2260\u2248\u2211\u220F\u222B\u221A\u221E\u2202\u2207\u03C0\u03B1\u03B2\u03B3\u03B4\u03BB\u03BC\u03C3\u03C6\u03C9\u0394\u03A9\u2192\u2190\u2194\u21D2^_\\]/g;

function numericRatio(text: string): number {
  const tokens = text.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0) return 0;
  let numeric = 0;
  for (const token of tokens) {
    const cleaned = token.replace(/[^0-9A-Za-z%.,+-]/g, '');
    if (cleaned.length > 0 && /\d/.test(cleaned)) numeric++;
  }
  return numeric / tokens.length;
}

function looksLikeMath(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 260) return false;
  const nonSpace = trimmed.replace(/\s+/g, '');
  if (nonSpace.length === 0) return false;
  const matches = (nonSpace.match(MATH_SYMBOL_PATTERN) ?? []).length;
  if (matches < 2) return false;
  const ratio = matches / nonSpace.length;
  if (ratio < 0.12) return false;
  const letters = (nonSpace.match(/[A-Za-z]/g) ?? []).length;
  const digitAndSymbols = nonSpace.length - letters;
  return digitAndSymbols >= letters * 0.5 || ratio >= 0.25;
}

/**
 * Deterministic structural classifier ported from structural_analysis.dart.
 * Returns one category set per block in input order.
 */
export function classifyStructural(
  blocks: ExtractedBlock[],
  pageCount: number,
): StructuralCategory[][] {
  if (blocks.length === 0) return [];
  const distinctPages = new Set(blocks.map((b) => b.sourcePage)).size || pageCount;
  const bodyFonts = blocks
    .filter((b) => b.kind === 'body' && b.fontSize > 0)
    .map((b) => b.fontSize);
  const medianBodyFont = median(bodyFonts);
  const repeatedPages = new Map<string, Set<number>>();
  for (const block of blocks) {
    const inBand = block.bounds[1] <= 0.14 || block.bounds[3] >= 0.86;
    if (!inBand) continue;
    const key = normalizeRunningText(block.text);
    if (key.length === 0) continue;
    let set = repeatedPages.get(key);
    if (!set) {
      set = new Set<number>();
      repeatedPages.set(key, set);
    }
    set.add(block.sourcePage);
  }
  const repeatedThreshold = Math.max(2, Math.ceil(distinctPages * 0.5));
  const repeated = new Set<string>();
  for (const [key, pages] of repeatedPages) {
    if (pages.size >= repeatedThreshold) repeated.add(key);
  }

  const pageBlockIndices = new Map<number, number[]>();
  blocks.forEach((block, index) => {
    const list = pageBlockIndices.get(block.sourcePage) ?? [];
    list.push(index);
    pageBlockIndices.set(block.sourcePage, list);
  });

  return blocks.map((block, index) => {
    const categories: StructuralCategory[] = [];
    const trimmed = block.text.trim();
    if (trimmed.length === 0) return categories;
    const [left, top, right, bottom] = block.bounds;
    const inHeaderBand = top <= 0.13;
    const inFooterBand = bottom >= 0.87;
    const inExtremeBand = top <= 0.08 || bottom >= 0.92;
    const shortText = trimmed.length <= 120;
    const normalized = normalizeRunningText(trimmed);
    const pageNumber = shortText && PAGE_NUMBER_PATTERN.test(trimmed);
    const repeatedLine =
      shortText && (inHeaderBand || inFooterBand) && repeated.has(normalized);
    const smallFont =
      medianBodyFont > 0 &&
      block.fontSize > 0 &&
      block.fontSize <= 0.82 * medianBodyFont;
    const headerFooter =
      (inHeaderBand || inFooterBand) &&
      (pageNumber || repeatedLine || smallFont) &&
      !(block.kind === 'heading' && !repeatedLine && !pageNumber && !smallFont);
    const footnote =
      bottom >= 0.78 &&
      shortText &&
      (block.leadingSuperSub ||
        ((smallFont || inExtremeBand) && FOOTNOTE_MARKER_PATTERN.test(trimmed)));
    if (headerFooter || footnote) categories.push('headerFooterFootnote');

    const figureCaption = FIGURE_CAPTION_PATTERN.test(trimmed);
    const tableCaption = TABLE_CAPTION_PATTERN.test(trimmed);
    if (figureCaption) categories.push('figureCaption');
    if (tableCaption) categories.push('tableChartGraphCaption');

    const numeric = numericRatio(trimmed);
    let tableLike =
      block.kind === 'body' &&
      block.lineCount >= 2 &&
      (block.wideGapLines >= 2 ||
        (block.wideGapLines >= 1 && numeric >= 0.35) ||
        (block.lineCount >= 3 && numeric >= 0.55 && block.wideGapLines >= 1));
    if (!tableLike && block.kind === 'body' && block.lineCount >= 2) {
      for (const otherIndex of pageBlockIndices.get(block.sourcePage) ?? []) {
        if (otherIndex === index) continue;
        const other = blocks[otherIndex];
        if (!TABLE_CAPTION_PATTERN.test(other.text.trim())) continue;
        const verticalGap =
          other.bounds[1] >= bottom
            ? other.bounds[1] - bottom
            : top - other.bounds[3];
        if (verticalGap >= -0.01 && verticalGap <= 0.08) {
          if (block.wideGapLines >= 1 || numeric >= 0.3) {
            tableLike = true;
            break;
          }
        }
      }
    }
    if (tableLike && !tableCaption && !headerFooter) {
      categories.push('tableChartGraph');
    }
    if (block.kind === 'body' && looksLikeMath(trimmed)) {
      categories.push('mathFormula');
    }
    void left;
    void right;
    return categories;
  });
}

// ---- Chapters and contents tree ------------------------------------------

export interface StructureResult {
  chapters: StoredChapter[];
  toc: TocEntry[];
}

export function buildStructure(
  blocks: ExtractedBlock[],
  outline: OutlineItem[],
  documentId: string,
): StructureResult {
  const withIds = blocks.map((block, index) => ({
    block,
    id: `${documentId}-p${index}`,
    orderIndex: index,
  }));
  const toc: TocEntry[] = [];
  const chapters: StoredChapter[] = [];

  const makeChapter = (
    title: string,
    startPage: number,
    items: typeof withIds,
    chapterId: string,
  ): StoredChapter => ({
    id: chapterId,
    documentId,
    title,
    orderIndex: chapters.length,
    startPage,
    paragraphs: items.map(({ block, id, orderIndex }) => {
      const paragraph: Paragraph = {
        id,
        documentId,
        chapterId,
        orderIndex,
        kind: block.kind,
        text: block.text,
        sourcePage: block.sourcePage,
        layout: block.layout,
      };
      return paragraph;
    }),
  });

  if (withIds.length === 0) {
    chapters.push({
      id: `${documentId}-c0`,
      documentId,
      title: 'Document',
      orderIndex: 0,
      startPage: 1,
      paragraphs: [],
    });
    toc.push({
      id: `${documentId}-t0`,
      parentId: null,
      title: 'Document',
      depth: 0,
      orderIndex: 0,
      targetChapterId: `${documentId}-c0`,
      targetParagraphId: '',
    });
    return { chapters, toc };
  }

  const cleanedOutline = outline
    .filter((item) => item.title.trim().length > 0 && item.page > 0)
    .map((item) => ({ ...item, title: item.title.trim() }));
  const firstPage = withIds[0].block.sourcePage;

  if (cleanedOutline.length > 0) {
    let chapterLevel = 0;
    const depthCounts = new Map<number, number>();
    for (const item of cleanedOutline) {
      depthCounts.set(item.depth, (depthCounts.get(item.depth) ?? 0) + 1);
    }
    if ((depthCounts.get(0) ?? 0) < 2) {
      const depths = [...depthCounts.keys()].sort((a, b) => a - b);
      const promoted = depths.find((d) => (depthCounts.get(d) ?? 0) >= 2);
      if (promoted !== undefined) chapterLevel = promoted;
    }
    const chapterEntries = cleanedOutline
      .filter((item) => item.depth === chapterLevel)
      .sort((a, b) => a.page - b.page);
    // Dedupe chapter starts sharing a page (keep the first).
    const starts: Array<{ title: string; page: number }> = [];
    const seenPages = new Set<number>();
    for (const entry of chapterEntries) {
      if (seenPages.has(entry.page)) continue;
      seenPages.add(entry.page);
      starts.push({ title: entry.title, page: entry.page });
    }
    if (starts.length === 0) starts.push({ title: 'Document', page: firstPage });
    if (starts[0].page > firstPage) {
      const frontBlocks = withIds.filter(
        (b) => b.block.sourcePage < starts[0].page,
      );
      if (frontBlocks.length > 0) {
        starts.unshift({ title: 'Front matter', page: firstPage });
      }
    }
    // Ensure chapter 0 exists if blocks precede first start.
    const sortedStarts = starts.sort((a, b) => a.page - b.page);
    for (let i = 0; i < sortedStarts.length; i++) {
      const start = sortedStarts[i];
      const endPage = i + 1 < sortedStarts.length ? sortedStarts[i + 1].page : Infinity;
      const items = withIds.filter(
        (b) => b.block.sourcePage >= start.page && b.block.sourcePage < endPage,
      );
      const chapterId = `${documentId}-c${i}`;
      chapters.push(makeChapter(start.title, start.page, items, chapterId));
    }
    // Any blocks left before the first chapter (front matter not detected).
    const firstStart = sortedStarts[0].page;
    if (firstStart > firstPage) {
      const frontItems = withIds.filter((b) => b.block.sourcePage < firstStart);
      if (frontItems.length > 0) {
        chapters.unshift(makeChapter('Front matter', firstPage, frontItems, `${documentId}-c-front`));
      }
    }
    // Rewrite chapter ids/order after possible unshift.
    chapters.forEach((chapter, i) => {
      chapter.orderIndex = i;
      chapter.id = `${documentId}-c${i}`;
      for (const paragraph of chapter.paragraphs) paragraph.chapterId = chapter.id;
    });

    const normalizeTitle = (value: string) =>
      value.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const targetForPage = (
      page: number,
      title: string,
    ): { chapter: StoredChapter; paragraphId: string } => {
      let best = chapters[0];
      for (const chapter of chapters) {
        if (chapter.startPage <= page) best = chapter;
      }
      const normalizedTitle = normalizeTitle(title);
      const matched = normalizedTitle
        ? best.paragraphs.find(
            (p) =>
              p.sourcePage === page && normalizeTitle(p.text) === normalizedTitle,
          ) ??
          best.paragraphs.find(
            (p) => normalizeTitle(p.text) === normalizedTitle,
          )
        : undefined;
      const inChapter =
        matched ??
        best.paragraphs.find((p) => p.sourcePage >= page) ??
        best.paragraphs[0];
      return { chapter: best, paragraphId: inChapter?.id ?? '' };
    };

    const parentStack: Array<{ depth: number; id: string }> = [];
    cleanedOutline.forEach((entry, index) => {
      const target = targetForPage(entry.page, entry.title);
      const depth = Math.max(0, entry.depth - chapterLevel);
      while (parentStack.length > 0 && parentStack[parentStack.length - 1].depth >= depth) {
        parentStack.pop();
      }
      const parentId = parentStack.length > 0 ? parentStack[parentStack.length - 1].id : null;
      const id = `${documentId}-t${index}`;
      toc.push({
        id,
        parentId,
        title: entry.title,
        depth,
        orderIndex: index,
        targetChapterId: target.chapter.id,
        targetParagraphId: target.paragraphId,
      });
      parentStack.push({ depth, id });
    });
    return { chapters, toc };
  }

  // No outline: headings become chapters.
  const headingIndices = withIds
    .map((entry, index) => (entry.block.kind === 'heading' ? index : -1))
    .filter((index) => index >= 0);
  if (headingIndices.length > 0) {
    const specs: Array<{ title: string; start: number; end: number; startPage: number; heading?: (typeof withIds)[number] }> = [];
    if (headingIndices[0] > 0) {
      specs.push({
        title: 'Front matter',
        start: 0,
        end: headingIndices[0],
        startPage: withIds[0].block.sourcePage,
      });
    }
    headingIndices.forEach((start, i) => {
      const end = i + 1 < headingIndices.length ? headingIndices[i + 1] : withIds.length;
      specs.push({
        title: withIds[start].block.text.trim(),
        start,
        end,
        startPage: withIds[start].block.sourcePage,
        heading: withIds[start],
      });
    });
    specs.forEach((spec, i) => {
      const chapterId = `${documentId}-c${i}`;
      chapters.push(
        makeChapter(
          spec.title,
          spec.startPage,
          withIds.slice(spec.start, spec.end),
          chapterId,
        ),
      );
      if (spec.heading) {
        toc.push({
          id: `${documentId}-t${toc.length}`,
          parentId: null,
          title: spec.title,
          depth: 0,
          orderIndex: toc.length,
          targetChapterId: chapterId,
          targetParagraphId: spec.heading.id,
        });
      } else {
        toc.push({
          id: `${documentId}-t${toc.length}`,
          parentId: null,
          title: 'Front matter',
          depth: 0,
          orderIndex: toc.length,
          targetChapterId: chapterId,
          targetParagraphId: `${documentId}-p0`,
        });
      }
    });
    return { chapters, toc };
  }

  // No outline and no headings: one Document chapter, one TOC entry per page.
  const chapterId = `${documentId}-c0`;
  chapters.push(makeChapter('Document', firstPage, withIds, chapterId));
  const pages = [...new Set(withIds.map((b) => b.block.sourcePage))].sort((a, b) => a - b);
  pages.forEach((pageNumber) => {
    const first = withIds.find((b) => b.block.sourcePage === pageNumber);
    if (!first) return;
    toc.push({
      id: `${documentId}-t${toc.length}`,
      parentId: null,
      title: `Page ${pageNumber}`,
      depth: 0,
      orderIndex: toc.length,
      targetChapterId: chapterId,
      targetParagraphId: first.id,
    });
  });
  return { chapters, toc };
}

/** Flattens a PDF outline tree into pre-order entries with resolved pages. */
export function flattenOutlineTree(
  tree: Array<{ title: string; dest: unknown; items?: unknown[] }>,
  resolvePage: (dest: unknown) => number | null,
): OutlineItem[] {
  const result: OutlineItem[] = [];
  const walk = (
    nodes: Array<{ title: string; dest: unknown; items?: unknown[] }>,
    depth: number,
  ) => {
    for (const node of nodes) {
      const page = resolvePage(node.dest);
      if (page !== null && page > 0) {
        result.push({ title: node.title, depth, page });
      }
      if (Array.isArray(node.items) && node.items.length > 0) {
        walk(
          node.items as Array<{ title: string; dest: unknown; items?: unknown[] }>,
          depth + 1,
        );
      }
    }
  };
  walk(tree, 0);
  return result;
}

export function buildDescription(blocks: ExtractedBlock[], fallback: string): string {
  const parts: string[] = [];
  let length = 0;
  for (const block of blocks) {
    if (block.kind !== 'body') continue;
    parts.push(block.text.trim());
    length += block.text.length;
    if (length >= 220) break;
  }
  const text = parts.join(' ').replace(/\s+/g, ' ').trim();
  if (text.length === 0) return fallback;
  return text.length > 320 ? `${text.slice(0, 317)}…` : text;
}
