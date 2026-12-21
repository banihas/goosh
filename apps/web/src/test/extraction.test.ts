import { describe, expect, it } from 'vitest';
import {
  buildLines,
  buildStructure,
  classifyStructural,
  computeLayoutStats,
  flattenOutlineTree,
  layoutPageBlocks,
  orderLinesByColumns,
  removeRunningHeadersFooters,
  type ExtractedBlock,
  type LayoutLine,
  type TextFragment,
} from '../lib/extraction';

function frag(
  text: string,
  left: number,
  top: number,
  width: number,
  fontSize = 10,
  extra: Partial<TextFragment> = {},
): TextFragment {
  return {
    text,
    left,
    top,
    right: left + width,
    bottom: top + fontSize,
    fontSize,
    ...extra,
  };
}

function line(
  text: string,
  left: number,
  top: number,
  width: number,
  fontSize = 10,
  extra: Partial<LayoutLine> = {},
): LayoutLine {
  return {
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
  };
}

function block(
  text: string,
  page: number,
  bounds: [number, number, number, number],
  extra: Partial<ExtractedBlock> = {},
): ExtractedBlock {
  return {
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
  };
}

describe('line grouping and reading order', () => {
  it('groups fragments into lines and restores word spaces', () => {
    const lines = buildLines(
      [
        frag('Hello', 20, 20, 25),
        frag('world', 50, 20, 25),
        frag('Second', 20, 40, 30),
        frag('line', 55, 40, 20),
      ],
      600,
      800,
    );
    expect(lines.map((l) => l.text)).toEqual(['Hello world', 'Second line']);
  });

  it('orders a two-column page left column then right column per band', () => {
    const lines: LayoutLine[] = [
      line('Big Page Title Across Both Columns', 60, 20, 480, 16),
      line('Left column first line', 40, 100, 220),
      line('Left column second', 40, 120, 210),
      line('Right column first', 330, 100, 220),
      line('Right column second', 330, 120, 220),
    ];
    const ordered = orderLinesByColumns(lines, 600);
    expect(ordered.map((l) => l.text)).toEqual([
      'Big Page Title Across Both Columns',
      'Left column first line',
      'Left column second',
      'Right column first',
      'Right column second',
    ]);
    expect(ordered[1].column).toBe(0);
    expect(ordered[3].column).toBe(1);
  });

  it('keeps single-column pages in vertical order', () => {
    const lines = [
      line('First', 60, 20, 400),
      line('Second', 60, 40, 400),
      line('Third', 60, 60, 400),
      line('Fourth', 60, 80, 400),
    ];
    const ordered = orderLinesByColumns(lines, 600);
    expect(ordered.every((l) => l.column === 0)).toBe(true);
    expect(ordered.map((l) => l.text)).toEqual([
      'First',
      'Second',
      'Third',
      'Fourth',
    ]);
  });
});

describe('running headers and footers', () => {
  it('removes repeated header/footer lines and standalone page numbers', () => {
    const pages = new Map<number, LayoutLine[]>();
    const heights = new Map<number, number>();
    for (let page = 1; page <= 6; page++) {
      pages.set(page, [
        line('The Goosh Reader', 40, 10, 150, 8),
        line(`Body text for page ${page}`, 40, 200, 400),
        line(String(page), 290, 770, 12, 8),
      ]);
      heights.set(page, 800);
    }
    const cleaned = removeRunningHeadersFooters(pages, heights, 6);
    for (let page = 1; page <= 6; page++) {
      expect(cleaned.get(page)?.map((l) => l.text)).toEqual([
        `Body text for page ${page}`,
      ]);
    }
  });

  it('keeps content when fewer than five pages exist', () => {
    const pages = new Map<number, LayoutLine[]>();
    const heights = new Map<number, number>();
    for (let page = 1; page <= 3; page++) {
      pages.set(page, [
        line('Chapter Heading', 40, 10, 150, 9),
        line(`Body text ${page}`, 40, 200, 400),
      ]);
      heights.set(page, 800);
    }
    const cleaned = removeRunningHeadersFooters(pages, heights, 3);
    // Page numbers are still stripped, but repeated-looking header text on a
    // short document is only stripped when it is a standalone page number.
    expect(cleaned.get(1)?.map((l) => l.text)).toContain('Chapter Heading');
    expect(cleaned.get(1)?.map((l) => l.text)).toContain('Body text 1');
  });
});

describe('block building', () => {
  const stats = { medianFontSize: 10, medianSpacing: 12 };

  it('classifies headings, merges flowing lines and splits paragraphs on gaps', () => {
    const lines = [
      line('Chapter One', 60, 40, 180, 22),
      line('First paragraph starts here and continues', 60, 120, 420),
      line('onto a second line with more words.', 60, 132, 330),
      line('A new paragraph after a larger gap appears', 60, 180, 420),
      line('and finishes here.', 60, 192, 160),
    ];
    const blocks = layoutPageBlocks(lines, 1, 600, 800, stats);
    expect(blocks[0].kind).toBe('heading');
    expect(blocks[0].text).toBe('Chapter One');
    expect(blocks[1].kind).toBe('body');
    expect(blocks[1].text).toBe(
      'First paragraph starts here and continues onto a second line with more words.',
    );
    expect(blocks[2].text).toBe(
      'A new paragraph after a larger gap appears and finishes here.',
    );
  });

  it('de-hyphenates words broken across lines without duplicating the suffix', () => {
    const lines = [
      line('The appro-', 60, 120, 120),
      line('priate passage continues here.', 60, 132, 240),
    ];
    const blocks = layoutPageBlocks(lines, 1, 600, 800, stats);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].text).toBe('The appropriate passage continues here.');
    expect(blocks[0].text).not.toContain('priate priate');
  });

  it('recognizes list items and separates bullets', () => {
    const lines = [
      line('• First item', 60, 120, 120),
      line('• Second item', 60, 132, 130),
    ];
    const blocks = layoutPageBlocks(lines, 1, 600, 800, stats);
    const kinds = blocks.map((b) => b.kind);
    expect(kinds).toContain('listItem');
    expect(blocks.some((b) => b.text.includes('First item'))).toBe(true);
    expect(blocks.some((b) => b.text.includes('Second item'))).toBe(true);
  });

  it('detects code blocks and preserves indentation', () => {
    const lines = [
      line('def add(a, b):', 60, 120, 110, 10),
      line('return a + b', 92, 132, 110, 10),
      line('print(add(1, 2))', 60, 144, 130, 10),
    ];
    const blocks = layoutPageBlocks(lines, 1, 600, 800, stats);
    const code = blocks.find((b) => b.kind === 'code');
    expect(code).toBeDefined();
    expect(code!.text).toContain('def add(a, b):');
    expect(code!.text.split('\n')[1]).toBe('    return a + b');
    expect(code!.text).not.toContain('\u0000');
  });

  it('adds inline code runs to ordinary prose', () => {
    const lines = [
      line('Call os.path.join(base, name) to build the path.', 60, 120, 360),
    ];
    const blocks = layoutPageBlocks(lines, 1, 600, 800, stats);
    expect(blocks[0].kind).toBe('body');
    const runs = blocks[0].layout.inlineCodeRuns ?? [];
    expect(runs.length).toBeGreaterThan(0);
    const slice = blocks[0].text.slice(runs[0].start, runs[0].end);
    expect(slice).toBe('os.path.join(base, name)');
  });

  it('computes layout stats and flags wide-gap tables', () => {
    const linesMap = new Map<number, LayoutLine[]>();
    linesMap.set(1, [
      line('Normal prose line one', 60, 100, 300),
      line('Normal prose line two', 60, 112, 300),
      line('Normal prose line three', 60, 124, 300),
    ]);
    const computed = computeLayoutStats(linesMap);
    expect(computed.medianFontSize).toBeGreaterThan(0);
    expect(computed.medianSpacing).toBe(12);

    const tableBlock = block(
      'Col A    Col B    123\nCol C    Col D    456',
      1,
      [0.1, 0.3, 0.9, 0.45],
      { lineCount: 2, wideGapLines: 2 },
    );
    const categories = classifyStructural([tableBlock], 1);
    expect(categories[0]).toContain('tableChartGraph');
  });
});

describe('structural classification', () => {
  it('flags running header/footer material, captions, figures and math', () => {
    const blocks = [
      block('Repeated Header', 1, [0.1, 0.03, 0.9, 0.06], { fontSize: 8 }),
      block('Repeated Header', 2, [0.1, 0.03, 0.9, 0.06], { fontSize: 8 }),
      block('Body text one', 1, [0.1, 0.3, 0.9, 0.4]),
      block('Body text two', 2, [0.1, 0.3, 0.9, 0.4]),
      block('Figure 1: Harbor map.', 1, [0.1, 0.6, 0.9, 0.64]),
      block('Table 2: Results summary', 1, [0.1, 0.7, 0.9, 0.73]),
      block('x^2 + y^2 = z^2', 2, [0.2, 0.5, 0.8, 0.55]),
    ];
    const categories = classifyStructural(blocks, 2);
    expect(categories[0]).toContain('headerFooterFootnote');
    expect(categories[2]).not.toContain('headerFooterFootnote');
    expect(categories[4]).toContain('figureCaption');
    expect(categories[5]).toContain('tableChartGraphCaption');
    expect(categories[6]).toContain('mathFormula');
  });
});

describe('chapter and contents structure', () => {
  const blocks: ExtractedBlock[] = [
    block('Preface text', 1, [0.1, 0.2, 0.9, 0.3]),
    block('First Chapter', 2, [0.1, 0.1, 0.9, 0.16], { kind: 'heading' }),
    block('Body of first chapter', 2, [0.1, 0.2, 0.9, 0.4]),
    block('Section A', 2, [0.1, 0.5, 0.9, 0.54], { kind: 'heading' }),
    block('Section body', 2, [0.1, 0.56, 0.9, 0.7]),
    block('Second Chapter', 4, [0.1, 0.1, 0.9, 0.16], { kind: 'heading' }),
    block('Body of second chapter', 4, [0.1, 0.2, 0.9, 0.4]),
  ];

  it('uses the outline, nesting subsections and mapping targets', () => {
    const outline = [
      { title: 'First Chapter', depth: 0, page: 2 },
      { title: 'Section A', depth: 1, page: 2 },
      { title: 'Second Chapter', depth: 0, page: 4 },
    ];
    const structure = buildStructure(blocks, outline, 'book1');
    expect(structure.chapters.map((c) => c.title)).toEqual([
      'Front matter',
      'First Chapter',
      'Second Chapter',
    ]);
    expect(structure.chapters[0].paragraphs).toHaveLength(1);
    const toc = structure.toc;
    expect(toc).toHaveLength(3);
    expect(toc[0]).toMatchObject({ title: 'First Chapter', depth: 0, parentId: null });
    expect(toc[1]).toMatchObject({ title: 'Section A', depth: 1 });
    expect(toc[1].parentId).toBe(toc[0].id);
    const firstChapter = structure.chapters[1];
    expect(
      firstChapter.paragraphs.some((p) => p.id === toc[0].targetParagraphId),
    ).toBe(true);
    const secondChapter = structure.chapters[2];
    expect(toc[2].targetChapterId).toBe(secondChapter.id);
    expect(structure.chapters[1].paragraphs.every((p) => p.sourcePage === 2)).toBe(true);
  });

  it('falls back to headings and front matter without an outline', () => {
    const structure = buildStructure(blocks, [], 'book1');
    expect(structure.chapters.map((c) => c.title)).toEqual([
      'Front matter',
      'First Chapter',
      'Section A',
      'Second Chapter',
    ]);
    expect(structure.toc.map((t) => t.title)).toEqual([
      'Front matter',
      'First Chapter',
      'Section A',
      'Second Chapter',
    ]);
    expect(structure.toc.every((t) => t.depth === 0)).toBe(true);
  });

  it('creates a Document chapter with per-page contents when nothing else exists', () => {
    const plain = [
      block('Plain text page one', 1, [0.1, 0.2, 0.9, 0.3]),
      block('Plain text page two', 2, [0.1, 0.2, 0.9, 0.3]),
    ];
    const structure = buildStructure(plain, [], 'book1');
    expect(structure.chapters).toHaveLength(1);
    expect(structure.chapters[0].title).toBe('Document');
    expect(structure.toc.map((t) => t.title)).toEqual(['Page 1', 'Page 2']);
    expect(structure.toc[1].targetChapterId).toBe(structure.chapters[0].id);
  });

  it('flattens nested outline trees with page resolution', () => {
    const tree = [
      {
        title: 'Part One',
        dest: 'p1',
        items: [
          { title: 'Chapter 1', dest: 'p2' },
          { title: 'Chapter 2', dest: 'p3', items: [{ title: 'Deep', dest: 'p4' }] },
        ],
      },
    ];
    const pages: Record<string, number> = { p1: 1, p2: 2, p3: 5, p4: 6 };
    const flat = flattenOutlineTree(tree, (dest) =>
      typeof dest === 'string' ? pages[dest] ?? null : null,
    );
    expect(flat).toEqual([
      { title: 'Part One', depth: 0, page: 1 },
      { title: 'Chapter 1', depth: 1, page: 2 },
      { title: 'Chapter 2', depth: 1, page: 5 },
      { title: 'Deep', depth: 2, page: 6 },
    ]);
  });
});
