import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT_TEXT_FILTER } from '../src/types';
import {
  decodeTextFilter,
  filterParagraphText,
  normalizeTextFilter,
  originalRange,
  originalRanges,
  filteredOffsetForOriginal,
  summarizeTextFilter,
} from '../src/lib/textFilter';
import { buildNarrationUnits, sentenceRangesForParagraph } from '../src/lib/narration';
import {
  codeBlocksContinueAcrossPages,
  findInlineCodeRuns,
  isCommentLine,
  isLikelyCodeBlock,
  isLikelyCodeLine,
  lineScore,
} from '../src/lib/codeDetection';
import {
  buildDescription,
  buildLines,
  buildStructure,
  classifyStructural,
  computeLayoutStats,
  estimatedFontSize,
  flattenOutlineTree,
  isCaptionText,
  layoutPageBlocks,
  normalizeRunningText,
  orderLinesByColumns,
  removeRunningHeadersFooters,
  type ExtractedBlock,
  type LayoutLine,
  type TextFragment,
} from '../src/lib/extraction';
import {
  computeLinesPerPage,
  estimateEntryLines,
  paginateEntries,
  type ReaderEntry,
} from '../src/lib/readerLayout';
import { fnv1a32 } from '../src/lib/hash';

const outDir = path.resolve(process.cwd(), '../../crates/goosh-core/tests/fixtures');
fs.mkdirSync(outDir, { recursive: true });
const write = (name: string, data: unknown) => {
  fs.writeFileSync(path.join(outDir, name), JSON.stringify(data, null, 2) + '\n');
};

const settings = (patch: Partial<typeof DEFAULT_TEXT_FILTER> = {}) => ({
  ...DEFAULT_TEXT_FILTER,
  ...patch,
});

// ---------------- text_filter ----------------
const filterInputs: Array<{
  name: string;
  text: string;
  layout: any;
  settings: any;
}> = [
  { name: 'default', text: 'Hello world. Second sentence!', layout: {}, settings: settings() },
  {
    name: 'nested-round',
    text: 'Alpha (outer (inner) still) omega [keep] unmatched ( open.',
    layout: {},
    settings: settings({ skipRoundBrackets: true }),
  },
  {
    name: 'all-brackets',
    text: 'Before (across\nlines. And sentence) after [square {nested} ok] done.',
    layout: {},
    settings: settings({ skipRoundBrackets: true, skipSquareBrackets: true, skipCurlyBrackets: true }),
  },
  {
    name: 'urls',
    text: 'Read https://example.com/a/b?x=1, or visit www.example.org/test. Then continue. Bare http:// and www.x',
    layout: {},
    settings: settings({ skipUrls: true }),
  },
  {
    name: 'super-sub',
    text: 'Water H₂O and x2 end. y³+z¹',
    layout: { superSubRuns: [{ start: 15, end: 16, kind: 1 }] },
    settings: settings({ skipSuperscriptsSubscripts: true }),
  },
  {
    name: 'vertical',
    text: 'Normal text vertical part end.',
    layout: { verticalRuns: [{ start: 12, end: 20, kind: 1 }] },
    settings: settings({ skipVerticalText: true }),
  },
  {
    name: 'vertical-block',
    text: 'Normal text vertical part end.',
    layout: { vertical: true },
    settings: settings({ skipVerticalText: true }),
  },
  {
    name: 'cleanup',
    text: 'Keep (remove) this . And [x], done!',
    layout: {},
    settings: settings({ skipRoundBrackets: true, skipSquareBrackets: true }),
  },
  {
    name: 'empty-after-brackets',
    text: ' (only brackets) ',
    layout: {},
    settings: settings({ skipRoundBrackets: true }),
  },
  {
    name: 'structural-caption',
    text: 'Figure 1: Harbor map.',
    layout: { structural: ['figureCaption'] },
    settings: settings({ skipFigureCaptions: true }),
  },
  {
    name: 'structural-math',
    text: 'x^2 + y^2 = z^2',
    layout: { structural: ['mathFormula'] },
    settings: settings({ skipMathFormulas: true }),
  },
  {
    name: 'structural-independent',
    text: 'Figure 1: Harbor map.',
    layout: { structural: ['figureCaption'] },
    settings: settings({ skipMathFormulas: true }),
  },
  {
    name: 'margins-spans',
    text: 'Header line Body line Footer line',
    layout: {
      spans: [
        { start: 0, end: 11, left: 0.1, top: 0.02, right: 0.9, bottom: 0.06 },
        { start: 12, end: 22, left: 0.1, top: 0.4, right: 0.9, bottom: 0.45 },
        { start: 22, end: 34, left: 0.1, top: 0.95, right: 0.9, bottom: 0.99 },
      ],
    },
    settings: settings({ marginTop: 10, marginBottom: 10 }),
  },
  {
    name: 'margins-bounds',
    text: 'Whole paragraph',
    layout: { bounds: [0.1, 0.01, 0.9, 0.05] },
    settings: settings({ marginTop: 10 }),
  },
  {
    name: 'astral-brackets',
    text: 'Hi 😀 (skip) there. 日本語 [x] 完了.',
    layout: {},
    settings: settings({ skipRoundBrackets: true, skipSquareBrackets: true }),
  },
  {
    name: 'rtl',
    text: 'مرحبا (skip) بالعالم.',
    layout: {},
    settings: settings({ skipRoundBrackets: true }),
  },
  {
    name: 'out-of-range-runs',
    text: 'Short text',
    layout: { superSubRuns: [{ start: -5, end: 2, kind: 1 }, { start: 4, end: 100, kind: 1 }] },
    settings: settings({ skipSuperscriptsSubscripts: true }),
  },
  { name: 'empty', text: '', layout: {}, settings: settings({ skipUrls: true }) },
  { name: 'whitespace', text: '  \n\t ', layout: {}, settings: settings() },
  {
    name: 'unmatched-closers',
    text: 'A ) B ] C } D ( E [ F { G.',
    layout: {},
    settings: settings({ skipRoundBrackets: true, skipSquareBrackets: true, skipCurlyBrackets: true }),
  },
];

const filterCases = filterInputs.map((item) => {
  const filtered = filterParagraphText(item.text, item.layout, item.settings);
  const len = filtered.text.length;
  const queries: any[] = [];
  const probeRanges = [
    [0, len],
    [0, Math.min(3, len)],
    [Math.floor(len / 3), Math.floor((2 * len) / 3)],
    [Math.max(0, len - 2), len],
  ];
  for (const [fs, fe] of probeRanges) {
    queries.push({
      filteredStart: fs,
      filteredEnd: fe,
      ranges: originalRanges(filtered, fs, fe),
      range: originalRange(filtered, fs, fe),
    });
  }
  const offsetQueries = [0, 2, Math.floor(item.text.length / 2), Math.max(0, item.text.length - 1)].map(
    (originalOffset) => ({
      originalOffset,
      filteredOffset: filteredOffsetForOriginal(filtered, originalOffset),
    }),
  );
  return {
    name: item.name,
    text: item.text,
    layout: item.layout,
    settings: item.settings,
    filtered,
    queries,
    offsetQueries,
  };
});

const decodeCases = [
  { raw: 'nonsense', decoded: decodeTextFilter('nonsense') },
  { raw: null, decoded: decodeTextFilter(null) },
  { raw: 42, decoded: decodeTextFilter(42) },
  { raw: [], decoded: decodeTextFilter([]) },
  { raw: { marginTop: 90, skipUrls: true, skipRoundBrackets: 'yes', marginLeft: -4 }, decoded: decodeTextFilter({ marginTop: 90, skipUrls: true, skipRoundBrackets: 'yes', marginLeft: -4 }) },
  { raw: { marginTop: 200, skipUrls: true }, decoded: decodeTextFilter({ marginTop: 200, skipUrls: true }) },
  { raw: {}, decoded: decodeTextFilter({}) },
];

const normalizeCases = [
  { marginTop: 90, marginBottom: -3, marginLeft: 12.5, marginRight: 0, skipUrls: true },
  { ...DEFAULT_TEXT_FILTER },
].map((input) => ({
  input: { ...DEFAULT_TEXT_FILTER, ...input },
  normalized: normalizeTextFilter({ ...DEFAULT_TEXT_FILTER, ...input }),
  summary: summarizeTextFilter({ ...DEFAULT_TEXT_FILTER, ...input }),
}));

write('text_filter.json', {
  filterCases,
  decodeCases,
  normalizeCases,
});

// ---------------- narration ----------------
const paragraph = (id: string, text: string, layout?: any, kind: any = 'body') => ({
  id,
  documentId: 'book1',
  chapterId: 'c1',
  orderIndex: 0,
  kind,
  text,
  sourcePage: 1,
  ...(layout ? { layout } : {}),
});

const narrationChapters = [
  {
    id: 'c1',
    documentId: 'book1',
    title: 'One',
    orderIndex: 0,
    startPage: 1,
    paragraphs: [
      paragraph('p1', 'First sentence (aside skip) here. Second sentence.'),
      paragraph('p2', 'Figure 1: A caption.', { structural: ['figureCaption'] }, 'heading'),
      paragraph('p3', 'Visit https://example.com/demo for more. Done.'),
      paragraph('p4', 'Page 1', undefined, 'pagePlaceholder'),
      paragraph('p5', 'Hello... world?! "Quoted."\nNext line without punctuation'),
      paragraph('p6', ''),
      paragraph('p7', 'Emoji 😀 (skip) café. 日本語の文。 Arabic: مرحبا.'),
      paragraph('p8', '   \n\t '),
      paragraph('p9', 'Trailing words without punctuation'),
    ],
  },
  {
    id: 'c2',
    documentId: 'book1',
    title: 'Two',
    orderIndex: 1,
    startPage: 2,
    paragraphs: [
      paragraph('q1', 'Chapter two begins. It ends.'),
      paragraph('q2', 'A (kept) line with [square].'),
    ],
  },
];
const narrationSettings = [
  settings(),
  settings({ skipRoundBrackets: true, skipUrls: true, skipFigureCaptions: true }),
  settings({ skipRoundBrackets: true, skipSquareBrackets: true, skipUrls: true, skipFigureCaptions: true }),
];
const narrationCases = narrationSettings.map((s) => ({
  settings: s,
  chapters: narrationChapters,
  units: buildNarrationUnits('book1', narrationChapters as any, s),
}));

const sentenceCases = [
  { name: 'plain', text: 'First. Second! Third?', layout: {}, settings: settings() },
  { name: 'filtered', text: 'Alpha (skip) one. Beta two.', layout: {}, settings: settings({ skipRoundBrackets: true }) },
  { name: 'quotes', text: 'He said "Hi." She left. Next', layout: {}, settings: settings() },
  { name: 'astral', text: 'Hi 😀. Café (skip) 日本語.', layout: {}, settings: settings({ skipRoundBrackets: true }) },
  { name: 'empty', text: '', layout: {}, settings: settings() },
  { name: 'whitespace', text: '   ', layout: {}, settings: settings() },
].map((item) => ({
  ...item,
  ranges: sentenceRangesForParagraph(item.text, item.settings, item.layout),
}));
write('narration.json', { cases: narrationCases, sentenceCases });

// ---------------- code_detection ----------------
const lineInputs = [
  { text: 'def greet(name):', indented: false },
  { text: '    return f"Hello {name}"', indented: true },
  { text: 'git status --short', indented: false },
  { text: '$ pnpm install', indented: false },
  { text: 'const total = items.length;', indented: false },
  { text: 'total_count = 0', indented: false },
  { text: 'This is an ordinary sentence that should read as prose rather than code.', indented: false },
  { text: 'https://example.com/docs', indented: false },
  { text: '# explain the next step', indented: false },
  { text: '// note', indented: false },
  { text: '#include <stdio.h>', indented: false },
  { text: 'if (value > threshold) {', indented: false },
  { text: 'for i in range(10):', indented: true },
  { text: 'while (x) {', indented: false },
  { text: 'class Foo:', indented: false },
  { text: 'from os.path import join as j', indented: false },
  { text: '@decorator', indented: false },
  { text: 'else:', indented: false },
  { text: 'value = 1,', indented: false },
  { text: '{"key": "value"}', indented: false },
  { text: 'name: value', indented: false },
  { text: 'x = a + b * c', indented: false },
  { text: 'print("hello")', indented: false },
  { text: 'unknown_thing()', indented: false },
  { text: 'macOS menu', indented: false },
  { text: 'hello world', indented: false },
  { text: '', indented: false },
  { text: '   ', indented: false },
  { text: '日本語の説明です。', indented: false },
  { text: 'مرحبا بالعالم', indented: false },
  { text: '😀 def not: really', indented: false },
  { text: 'echo "hi"', indented: false },
  { text: 'ls -la /tmp', indented: false },
  { text: 'docker compose up -d', indented: false },
  { text: 'return value', indented: false },
  { text: 'return', indented: false },
  { text: 'pass', indented: false },
  { text: '}', indented: false },
  { text: '});', indented: false },
  { text: 'foo.bar(1, 2);', indented: false },
  { text: 'if x > 5:', indented: false },
  { text: 'if x is None:', indented: false },
  { text: 'This line is long enough to be prose and ends with a period.', indented: false },
  { text: '/* block comment */', indented: false },
  { text: 'foo-bar_command --flag', indented: false },
];
const lineCases = lineInputs.map((item) => ({
  ...item,
  score: lineScore(item.text, item.indented),
  likely: isLikelyCodeLine(item.text, item.indented),
  comment: isCommentLine(item.text),
}));
const blockInputs: Array<Array<{ text: string; indented?: boolean }>> = [
  [{ text: 'def greet(name):' }, { text: '    return f"Hello {name}"', indented: true }],
  [{ text: 'This is an ordinary sentence that should read as prose rather than code.' }],
  [
    { text: 'The quick brown fox jumps over the lazy dog.' },
    { text: 'It was a bright cold day in April, and the clocks were striking.' },
  ],
  [{ text: '# just a comment' }],
  [{ text: 'def run():' }],
  [{ text: 'x = 1' }, { text: 'y = 2' }],
  [{ text: 'x = 1' }, { text: 'The quick brown fox jumps over the lazy dog.' }],
  [{ text: 'print("a")' }, { text: 'print("b")' }],
  [],
];
const blockCases = blockInputs.map((lines) => ({ lines, likely: isLikelyCodeBlock(lines) }));
const continueCases = [
  { prev: 'def run():\n    value = 1', next: '    return value', aligned: true },
  { prev: 'value = 1', next: '    return value', aligned: true },
  { prev: 'value = 1', next: 'return value', aligned: true },
  { prev: 'value = 1,', next: 'next_value = 2', aligned: true },
  { prev: 'value = 1,', next: 'next_value = 2', aligned: false },
  { prev: 'if x:', next: '    pass', aligned: true },
  { prev: 'foo(', next: 'bar)', aligned: true },
  { prev: 'a\n', next: 'b', aligned: true },
].map((item) => ({
  ...item,
  continues: codeBlocksContinueAcrossPages(item.prev, item.next, item.aligned),
}));
const inlineInputs = [
  'Run `go test ./...`, then call os.path.join(base, "x") or sys.argv and check https://example.com/a.',
  'The total_count value is fine here.',
  'Email reader@example.com for details.',
  'Simple prose with no code at all.',
  'Edit src/main.ts and read config.yaml before running.',
  'Call pandas.read_csv(path) at https://pandas.pydata.org/docs.',
  'Use std::vector<int> and foo::bar() in C++.',
  'Range a.b.c and x.y and i.e. e.g. U.S.A.',
  'Run `npm install`, then `pnpm build`.',
  'git status --short and npm run build && ls -la /tmp',
  'Set x = 1 and check a == b or a >= b.',
  'Email a@b.co or path ./src/lib/core.ts or /usr/local/bin/go.',
  '日本語 `code` の説明と os.path.join(a, b)。',
  '😀 `emoji` path/file.py okay',
  '',
  '   ',
  'A standalone single_underscore word.',
  'URL https://example.com/a). trailing',
  'foo(bar) and unknown() and print(a, b)',
].map((text) => {
  const runs = findInlineCodeRuns(text);
  return {
    text,
    runs,
    slices: runs.map((r) => text.slice(r.start, r.end)),
  };
});
write('code_detection.json', { lineCases, blockCases, continueCases, inlineCases: inlineInputs });

// ---------------- extraction ----------------
const f = (
  text: string,
  left: number,
  top: number,
  width: number,
  fontSize = 10,
  extra: Partial<TextFragment> = {},
): TextFragment => ({
  text,
  left,
  top,
  right: left + width,
  bottom: top + fontSize,
  fontSize,
  ...extra,
});
const ln = (
  text: string,
  left: number,
  top: number,
  width: number,
  fontSize = 10,
  extra: Partial<LayoutLine> = {},
): LayoutLine => ({
  text,
  left,
  right: left + width,
  top,
  bottom: top + fontSize,
  height: fontSize,
  fontSize,
  column: 0,
  vertical: false,
  mono: false,
  bold: false,
  wideGaps: 0,
  superSubRuns: [],
  verticalRuns: [],
  ...extra,
});

const fragmentCases = [
  {
    name: 'simple-line',
    fragments: [f('Hello', 20, 20, 25), f('world', 50, 20, 25), f('Second', 20, 40, 30), f('line', 55, 40, 20)],
  },
  {
    name: 'scripts-styles',
    fragments: [
      f('Water', 20, 20, 30, 10, { bold: true }),
      f('2', 52, 16, 5, 7, { script: 'sup' }),
      f('mono', 70, 20, 20, 10, { mono: true }),
    ],
  },
  {
    name: 'wide-gap',
    fragments: [f('ColA', 20, 20, 20), f('ColB', 200, 20, 20)],
  },
  {
    name: 'vertical-frag',
    fragments: [f('Vertical text', 300, 40, 20, 10, { vertical: true })],
  },
  {
    name: 'blank-fragments',
    fragments: [f('   ', 0, 0, 5), f('Real', 20, 20, 20)],
  },
  {
    name: 'unicode',
    fragments: [f('Hi 😀', 20, 20, 30), f('café', 60, 20, 25), f('日本語', 20, 40, 30)],
  },
  { name: 'empty', fragments: [] },
];
const fractionCases = fragmentCases.map((item) => ({
  ...item,
  pageWidth: 600,
  pageHeight: 800,
  lines: buildLines(item.fragments, 600, 800),
}));

const orderCases = [
  {
    name: 'two-column',
    pageWidth: 600,
    lines: [
      ln('Big Page Title Across Both Columns', 60, 20, 480, 16),
      ln('Left column first line', 40, 100, 220),
      ln('Left column second', 40, 120, 210),
      ln('Right column first', 330, 100, 220),
      ln('Right column second', 330, 120, 220),
    ],
  },
  {
    name: 'single-column',
    pageWidth: 600,
    lines: [ln('First', 60, 20, 400), ln('Second', 60, 40, 400), ln('Third', 60, 60, 400), ln('Fourth', 60, 80, 400)],
  },
  {
    name: 'vertical-mixed',
    pageWidth: 600,
    lines: [
      ln('Vertical', 500, 20, 20, 10, { vertical: true }),
      ln('First', 60, 20, 400),
      ln('Second', 60, 40, 400),
      ln('Third', 60, 60, 400),
    ],
  },
  { name: 'narrow', pageWidth: 0, lines: [ln('A', 10, 30, 20), ln('B', 10, 10, 20), ln('C', 5, 10, 20)] },
].map((item) => ({
  ...item,
  ordered: orderLinesByColumns(item.lines as LayoutLine[], item.pageWidth),
}));

const runningHeaderPages = () => {
  const pages: Array<{ pageNumber: number; lines: LayoutLine[] }> = [];
  const heights: Array<{ pageNumber: number; height: number }> = [];
  for (let page = 1; page <= 6; page++) {
    pages.push({
      pageNumber: page,
      lines: [
        ln('The Goosh Reader', 40, 10, 150, 8),
        ln(`Body text for page ${page}`, 40, 200, 400),
        ln(String(page), 290, 770, 12, 8),
      ],
    });
    heights.push({ pageNumber: page, height: 800 });
  }
  return { pages, heights };
};
const runningHeaderCases = [
  (() => {
    const { pages, heights } = runningHeaderPages();
    const map = new Map(pages.map((p) => [p.pageNumber, p.lines]));
    const heightsMap = new Map(heights.map((h) => [h.pageNumber, h.height]));
    const cleaned = removeRunningHeadersFooters(map, heightsMap, 6);
    return {
      name: 'six-pages',
      pages,
      heights,
      pageCount: 6,
      cleaned: [...cleaned.entries()].map(([pageNumber, lines]) => ({ pageNumber, lines })),
    };
  })(),
  (() => {
    const pages = [1, 2, 3].map((page) => ({
      pageNumber: page,
      lines: [ln('Chapter Heading', 40, 10, 150, 9), ln(`Body text ${page}`, 40, 200, 400)],
    }));
    const heights = [1, 2, 3].map((pageNumber) => ({ pageNumber, height: 800 }));
    const map = new Map(pages.map((p) => [p.pageNumber, p.lines]));
    const heightsMap = new Map(heights.map((h) => [h.pageNumber, h.height]));
    const cleaned = removeRunningHeadersFooters(map, heightsMap, 3);
    return {
      name: 'three-pages',
      pages,
      heights,
      pageCount: 3,
      cleaned: [...cleaned.entries()].map(([pageNumber, lines]) => ({ pageNumber, lines })),
    };
  })(),
  {
    name: 'empty-pages',
    pages: [] as any[],
    heights: [] as any[],
    pageCount: 0,
    cleaned: [] as any[],
  },
];

const statsPages = [
  {
    pageNumber: 1,
    lines: [
      ln('Normal prose line one', 60, 100, 300),
      ln('Normal prose line two', 60, 112, 300),
      ln('Normal prose line three', 60, 124, 300),
    ],
  },
  {
    pageNumber: 2,
    lines: [
      ln('Heading Two', 60, 50, 200, 20),
      ln('Body', 60, 100, 300, 10),
      ln('Body two', 60, 118, 300, 10),
    ],
  },
];
const statsMap = new Map(statsPages.map((p) => [p.pageNumber, p.lines]));
const statsExpected = computeLayoutStats(statsMap);

const blockBase = (
  text: string,
  page: number,
  bounds: [number, number, number, number],
  extra: Partial<ExtractedBlock> = {},
): ExtractedBlock => ({
  kind: 'body',
  text,
  sourcePage: page,
  layout: { bounds },
  fontSize: 10,
  wideGapLines: 0,
  lineCount: 1,
  column: 0,
  vertical: false,
  leadingSuperSub: false,
  bounds,
  ...extra,
});

const layoutCases = [
  {
    name: 'heading-paragraphs',
    pageNumber: 1,
    pageWidth: 600,
    pageHeight: 800,
    stats: { medianFontSize: 10, medianSpacing: 12 },
    lines: [
      ln('Chapter One', 60, 40, 180, 22),
      ln('First paragraph starts here and continues', 60, 120, 420),
      ln('onto a second line with more words.', 60, 132, 330),
      ln('A new paragraph after a larger gap appears', 60, 180, 420),
      ln('and finishes here.', 60, 192, 160),
    ],
  },
  {
    name: 'bullets',
    pageNumber: 1,
    pageWidth: 600,
    pageHeight: 800,
    stats: { medianFontSize: 10, medianSpacing: 12 },
    lines: [ln('• First item', 60, 120, 120), ln('• Second item', 60, 132, 130)],
  },
  {
    name: 'code-block',
    pageNumber: 1,
    pageWidth: 600,
    pageHeight: 800,
    stats: { medianFontSize: 10, medianSpacing: 12 },
    lines: [
      ln('def add(a, b):', 60, 120, 110, 10),
      ln('return a + b', 92, 132, 110, 10),
      ln('print(add(1, 2))', 60, 144, 130, 10),
    ],
  },
  {
    name: 'inline-code',
    pageNumber: 1,
    pageWidth: 600,
    pageHeight: 800,
    stats: { medianFontSize: 10, medianSpacing: 12 },
    lines: [ln('Call os.path.join(base, name) to build the path.', 60, 120, 360)],
  },
  {
    name: 'quotes-lists-unicode',
    pageNumber: 2,
    pageWidth: 600,
    pageHeight: 800,
    stats: { medianFontSize: 10, medianSpacing: 12 },
    lines: [
      ln('"A quoted line here."', 60, 100, 200),
      ln('日本語のテキストです。', 60, 120, 200),
      ln('مرحبا بالعالم', 60, 140, 200),
      ln('1. Ordered item', 60, 160, 200),
    ],
  },
  {
    name: 'empty-lines',
    pageNumber: 3,
    pageWidth: 600,
    pageHeight: 800,
    stats: { medianFontSize: 10, medianSpacing: 0 },
    lines: [],
  },
  {
    name: 'two-column-layout',
    pageNumber: 1,
    pageWidth: 600,
    pageHeight: 800,
    stats: { medianFontSize: 10, medianSpacing: 12 },
    lines: [
      ln('Full Width Title Across Columns', 40, 20, 500, 16),
      ln('Left one', 40, 100, 200),
      ln('Left two', 40, 112, 200),
      ln('Right one', 340, 100, 200),
      ln('Right two', 340, 112, 200),
    ],
  },
];
const layoutPageCases = layoutCases.map((item) => ({
  ...item,
  blocks: layoutPageBlocks(item.lines, item.pageNumber, item.pageWidth, item.pageHeight, item.stats),
}));

const classifyBlocks = [
  blockBase('Repeated Header', 1, [0.1, 0.03, 0.9, 0.06], { fontSize: 8 }),
  blockBase('Repeated Header', 2, [0.1, 0.03, 0.9, 0.06], { fontSize: 8 }),
  blockBase('Body text one', 1, [0.1, 0.3, 0.9, 0.4]),
  blockBase('Body text two', 2, [0.1, 0.3, 0.9, 0.4]),
  blockBase('Figure 1: Harbor map.', 1, [0.1, 0.6, 0.9, 0.64]),
  blockBase('Table 2: Results summary', 1, [0.1, 0.7, 0.9, 0.73]),
  blockBase('x^2 + y^2 = z^2', 2, [0.2, 0.5, 0.8, 0.55]),
  blockBase('Col A    Col B    123\nCol C    Col D    456', 1, [0.1, 0.3, 0.9, 0.45], {
    lineCount: 2,
    wideGapLines: 2,
  }),
  blockBase('1 Footnote text here', 2, [0.1, 0.8, 0.9, 0.83], { fontSize: 7 }),
  blockBase('12', 2, [0.4, 0.95, 0.6, 0.98], { fontSize: 8 }),
  blockBase('', 1, [0.1, 0.1, 0.9, 0.2]),
  blockBase('Fig. 3 Diagram caption', 1, [0.1, 0.5, 0.9, 0.53]),
  blockBase('Chart 4: Trend', 1, [0.1, 0.6, 0.9, 0.63]),
  blockBase('A body line under table caption', 1, [0.1, 0.8, 0.9, 0.85]),
  blockBase('Another line with numbers 12 34', 1, [0.1, 0.85, 0.9, 0.9], { lineCount: 2, wideGapLines: 1 }),
  blockBase('Heading caption', 2, [0.1, 0.01, 0.9, 0.05], { kind: 'heading', fontSize: 8 }),
  blockBase('Body with plus and equals sign in long prose text', 2, [0.1, 0.3, 0.9, 0.4]),
];
const classifyCases = [
  { name: 'assorted', pageCount: 2, blocks: classifyBlocks },
  { name: 'table-single', pageCount: 1, blocks: [blockBase('Col A    Col B    123\nCol C    Col D    456', 1, [0.1, 0.3, 0.9, 0.45], { lineCount: 2, wideGapLines: 2 })] },
  { name: 'empty', pageCount: 0, blocks: [] },
].map((item) => ({ ...item, categories: classifyStructural(item.blocks, item.pageCount) }));

// structure fixtures built from layoutPageBlocks output so layouts are full.
const structureBlocks: ExtractedBlock[] = [
  ...layoutPageBlocks(
    [
      ln('Preface text', 60, 100, 420),
      ln('First Chapter', 60, 40, 220, 22),
      ln('Body of first chapter continues here.', 60, 120, 420),
    ],
    1,
    600,
    800,
    { medianFontSize: 10, medianSpacing: 12 },
  ),
  ...layoutPageBlocks(
    [
      ln('Section A', 60, 40, 180, 18),
      ln('Section body text on page two.', 60, 120, 420),
    ],
    2,
    600,
    800,
    { medianFontSize: 10, medianSpacing: 12 },
  ),
  ...layoutPageBlocks(
    [ln('Second Chapter', 60, 40, 220, 22), ln('Body of second chapter.', 60, 120, 420)],
    4,
    600,
    800,
    { medianFontSize: 10, medianSpacing: 12 },
  ),
];
// Ensure deterministic page 1/2/4 content and heading blocks by overriding kinds.
structureBlocks[0] = { ...structureBlocks[0], kind: 'body', sourcePage: 1 };
for (const b of structureBlocks) {
  if (b.text === 'First Chapter' || b.text === 'Section A' || b.text === 'Second Chapter') {
    b.kind = 'heading';
  }
  if (b.text === 'Preface text') b.sourcePage = 1;
  if (b.text === 'Section body text on page two.') b.sourcePage = 2;
  if (b.text === 'Body of second chapter.') b.sourcePage = 4;
}
const outline = [
  { title: 'First Chapter', depth: 0, page: 2 },
  { title: 'Section A', depth: 1, page: 2 },
  { title: 'Second Chapter', depth: 0, page: 4 },
];
const structureCases = [
  {
    name: 'outline',
    documentId: 'book1',
    blocks: structureBlocks,
    outline,
    expected: buildStructure(structureBlocks, outline, 'book1'),
  },
  {
    name: 'headings',
    documentId: 'book1',
    blocks: structureBlocks,
    outline: [],
    expected: buildStructure(structureBlocks, [], 'book1'),
  },
  {
    name: 'plain',
    documentId: 'book1',
    blocks: structureBlocks.map((b) => ({ ...b, kind: 'body' as const })),
    outline: [],
    expected: buildStructure(structureBlocks.map((b) => ({ ...b, kind: 'body' as const })), [], 'book1'),
  },
  {
    name: 'empty',
    documentId: 'book1',
    blocks: [],
    outline: [],
    expected: buildStructure([], [], 'book1'),
  },
  {
    name: 'outline-promote',
    documentId: 'book2',
    blocks: structureBlocks,
    outline: [
      { title: 'Part', depth: 0, page: 1 },
      { title: 'Chapter A', depth: 1, page: 2 },
      { title: 'Chapter B', depth: 1, page: 4 },
    ],
    expected: buildStructure(
      structureBlocks,
      [
        { title: 'Part', depth: 0, page: 1 },
        { title: 'Chapter A', depth: 1, page: 2 },
        { title: 'Chapter B', depth: 1, page: 4 },
      ],
      'book2',
    ),
  },
];

const outlineTree = [
  {
    title: 'Part One',
    dest: 'p1',
    items: [
      { title: 'Chapter 1', dest: 'p2' },
      { title: 'Chapter 2', dest: 'p3', items: [{ title: 'Deep', dest: 'p4' }] },
      { title: 'No page', dest: 'missing' },
    ],
  },
  { title: 'Bad page', dest: 'p0' },
];
const outlinePages: Record<string, number> = { p0: 0, p1: 1, p2: 2, p3: 5, p4: 6 };
const outlineTreeExpected = flattenOutlineTree(outlineTree, (dest) =>
  typeof dest === 'string' ? outlinePages[dest] ?? null : null,
);

const descriptionCases = [
  {
    name: 'normal',
    blocks: [
      blockBase('  First body sentence.', 1, [0.1, 0.2, 0.9, 0.3]),
      blockBase('Heading ignored', 1, [0.1, 0.1, 0.9, 0.15], { kind: 'heading' }),
      blockBase('Second   body\nwith   spaces.', 1, [0.1, 0.3, 0.9, 0.4]),
    ],
    fallback: 'Fallback',
  },
  {
    name: 'truncate',
    blocks: [blockBase('word '.repeat(100), 1, [0.1, 0.2, 0.9, 0.3])],
    fallback: 'Fallback',
  },
  { name: 'fallback', blocks: [blockBase('Only heading', 1, [0.1, 0.1, 0.9, 0.2], { kind: 'heading' })], fallback: 'Fallback text' },
].map((item) => ({
  ...item,
  description: buildDescription(item.blocks, item.fallback),
}));

const miscCases = {
  normalizeRunning: [
    ['The Goosh Reader', normalizeRunningText('The Goosh Reader')],
    ['Page 12 of 34', normalizeRunningText('Page 12 of 34')],
    ['  Mixed\tCase  ', normalizeRunningText('  Mixed\tCase  ')],
    ['', normalizeRunningText('')],
    ['日本語 123', normalizeRunningText('日本語 123')],
  ].map(([input, output]) => ({ input, output })),
  fontSize: [
    { text: 'Hello', height: 10, fontSize: 0, expected: estimatedFontSize({ text: 'Hello', height: 10 }) },
    { text: 'hello', height: 10, fontSize: 0, expected: estimatedFontSize({ text: 'hello', height: 10 }) },
    { text: 'a,b', height: 10, fontSize: 0, expected: estimatedFontSize({ text: 'a,b', height: 10 }) },
    { text: 'abc', height: 10, fontSize: 12, expected: estimatedFontSize({ text: 'abc', height: 10, fontSize: 12 }) },
    { text: 'abc', height: 0, fontSize: 0, expected: estimatedFontSize({ text: 'abc', height: 0 }) },
    { text: '', height: 10, fontSize: 0, expected: estimatedFontSize({ text: '', height: 10 }) },
  ],
  captions: ['Figure 1: Map', 'fig. 2', 'Table 3: Results', 'Chart IV', 'Graph 2.1a', 'A figure caption', '', 'Figure', 'fig. 12b extra'].map(
    (text) => ({ text, caption: isCaptionText(text) }),
  ),
};

write('extraction.json', {
  fragmentCases: fractionCases,
  orderCases,
  runningHeaderCases,
  statsCases: [{ name: 'mixed', pages: statsPages, expected: statsExpected }],
  layoutPageCases,
  classifyCases,
  structureCases,
  outlineTreeCases: [{ tree: outlineTree, pages: outlinePages, expected: outlineTreeExpected }],
  descriptionCases,
  miscCases,
});

// ---------------- chunking / pagination ----------------
const paginateSettings = (fontSize: number, lineHeight: number, measure: number) => ({
  fontSize,
  lineHeight,
  measure,
});
const paginationEntries = [
  { id: 'h', isFigure: false, kind: 'heading' as const, text: 'Chapter One' },
  { id: 'p1', isFigure: false, kind: 'body' as const, text: 'A paragraph of body text. '.repeat(40) },
  { id: 'code', isFigure: false, kind: 'code' as const, text: 'def add(a, b):\n    return a + b\nprint(add(1, 2))' },
  { id: 'fig', isFigure: true, kind: 'body' as const, text: '' },
  { id: 'p2', isFigure: false, kind: 'body' as const, text: 'Short end.' },
  { id: 'q', isFigure: false, kind: 'quote' as const, text: '“Quoted body text.”' },
];
const paginationCases = [
  { fontSize: 19, lineHeight: 1.65, measure: 66 },
  { fontSize: 14, lineHeight: 1.3, measure: 40 },
  { fontSize: 24, lineHeight: 1.8, measure: 90 },
  { fontSize: 19, lineHeight: 1.65, measure: 30 },
].map((cfg) => {
  const s = paginateSettings(cfg.fontSize, cfg.lineHeight, cfg.measure);
  const linesPerPage = computeLinesPerPage(s);
  const entries: ReaderEntry[] = paginationEntries.map((e) =>
    e.isFigure
      ? ({ type: 'figure', figure: { id: e.id, chapterId: 'c1', orderIndex: 0, beforeParagraphId: null, sourcePage: 1, caption: '', dataUrl: '', width: 1, height: 1 } } as any)
      : ({
          type: 'paragraph',
          paragraph: {
            id: e.id,
            documentId: 'b1',
            chapterId: 'c1',
            orderIndex: 0,
            kind: e.kind,
            text: e.text,
            sourcePage: 1,
          },
        } as any),
  );
  const pages = paginateEntries(entries, s, linesPerPage);
  return {
    config: cfg,
    linesPerPage,
    estimate: paginationEntries.map((e) => estimateEntryLines(
      e.isFigure
        ? ({ type: 'figure', figure: { id: e.id, chapterId: 'c1', orderIndex: 0, beforeParagraphId: null, sourcePage: 1, caption: '', dataUrl: '', width: 1, height: 1 } } as any)
        : ({ type: 'paragraph', paragraph: { id: e.id, documentId: 'b1', chapterId: 'c1', orderIndex: 0, kind: e.kind, text: e.text, sourcePage: 1 } } as any),
      s,
    )),
    entries: paginationEntries,
    pages: pages.map((page) => page.map((entry) => paginationEntries.findIndex((e) => e.id === (entry.type === 'figure' ? entry.figure.id : entry.paragraph.id)))),
  };
});
const chunkingData = {
  sentenceCases: [
    { text: 'One. Two! Three?\nFour', spans: sentenceSpansTs('One. Two! Three?\nFour') },
  ],
  paginationCases,
};
function sentenceSpansTs(text: string) {
  return buildNarrationUnits('b', [{ id: 'c', documentId: 'b', title: 't', orderIndex: 0, startPage: 1, paragraphs: [paragraph('p', text)] }] as any, settings()).map((u) => u.speakText);
}
write('chunking.json', chunkingData);

// ---------------- hash ----------------
const hashStrings = ['', 'hello', 'Goosh — PDF', '😀 café 日本語', 'v1\ntext\n', 'a'.repeat(1000)];
const hashCases = hashStrings.map((input) => ({
  input,
  fnv1a32: fnv1a32(input),
  sha256: crypto.createHash('sha256').update(Buffer.from(input, 'utf8')).digest('hex'),
}));
const ttsKeyCases = [
  { providerId: 'elevenlabs', modelId: 'eleven_multilingual_v2', voiceId: 'voice_1', text: 'Hello world.' },
  { providerId: 'openrouter', modelId: 'openai/gpt-4o-mini-tts', voiceId: null, text: 'Line one\nLine two 😀' },
  { providerId: '', modelId: '', voiceId: '', text: '' },
].map((item) => {
  const payload = `v1\n${item.providerId}\n${item.modelId}\n${item.voiceId ?? ''}\nmp3\n${item.text}`;
  return {
    ...item,
    key: crypto.createHash('sha256').update(Buffer.from(payload, 'utf8')).digest('hex'),
  };
});
write('hash.json', {
  hashCases,
  ttsKeyCases,
  contentHashes: hashStrings.map((input) => ({
    bytesUtf8: input,
    sha256: crypto.createHash('sha256').update(Buffer.from(input, 'utf8')).digest('hex'),
    fnvFallback: `fnv-${(() => {
      let h = 0x811c9dc5;
      const bytes = Buffer.from(input, 'utf8');
      for (const b of bytes) {
        h ^= b;
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      return (h >>> 0).toString(16).padStart(8, '0');
    })()}`,
  })),
});
console.log('Wrote fixtures to', outDir);
