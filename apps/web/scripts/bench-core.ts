/**
 * Micro-benchmark: TypeScript implementations vs goosh-core WASM (including
 * JSON boundary overhead) on a synthetic full-book workload.
 *
 * Run from apps/web with vite-node (installed transitively via vitest):
 *   node <vite-node.mjs> scripts/bench-core.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_TEXT_FILTER,
  type LayoutLine,
  type Paragraph,
  type StoredChapter,
  type TextFilterSettings,
} from '../src/types';
import { filterParagraphText } from '../src/lib/textFilter';
import { buildNarrationUnits } from '../src/lib/narration';
import {
  classifyStructural,
  layoutPageBlocks,
  buildStructure,
  type ExtractedBlock,
  type OutlineItem,
} from '../src/lib/extraction';
import {
  computeLinesPerPage,
  paginateEntries,
  type ReaderEntry,
} from '../src/lib/readerLayout';
import initWasm, * as wasm from '../src/wasm/goosh-core/goosh_core';

const settingsDefault: TextFilterSettings = { ...DEFAULT_TEXT_FILTER };
const settingsFiltered: TextFilterSettings = {
  ...DEFAULT_TEXT_FILTER,
  skipRoundBrackets: true,
  skipUrls: true,
  skipFigureCaptions: true,
};

function makeText(i: number): string {
  const base = `Paragraph ${i} explains the architecture of the reading room (with a small parenthetical aside) and continues with enough words to form several sentences. `;
  const url = i % 4 === 0 ? 'See https://example.com/docs/page for details. ' : '';
  return (
    base +
    url +
    'The second sentence contains "quoted speech" and numbers like 42. The final sentence closes the paragraph.'
  );
}

function makeChapters(): StoredChapter[] {
  const chapters: StoredChapter[] = [];
  let order = 0;
  for (let c = 0; c < 8; c++) {
    const paragraphs: Paragraph[] = [];
    for (let p = 0; p < 40; p++, order++) {
      paragraphs.push({
        id: `b-p${order}`,
        bookId: 'book1',
        chapterId: `b-c${c}`,
        orderIndex: order,
        kind: p === 0 ? 'heading' : p % 17 === 0 ? 'quote' : 'body',
        text: makeText(order),
        sourcePage: c + 1,
        layout:
          p % 5 === 0
            ? { structural: p % 10 === 0 ? ['figureCaption'] : ['headerFooterFootnote'] }
            : undefined,
      });
    }
    chapters.push({
      id: `b-c${c}`,
      bookId: 'book1',
      title: `Chapter ${c + 1}`,
      orderIndex: c,
      startPage: c + 1,
      paragraphs,
    });
  }
  return chapters;
}

function makeLines(page: number): LayoutLine[] {
  const lines: LayoutLine[] = [];
  const baseTop = 100;
  for (let i = 0; i < 36; i++) {
    const isCode = i >= 24 && i < 32;
    const text = isCode
      ? i === 24
        ? 'def process(items):'
        : i === 25
          ? 'return [x * 2 for x in items]'
          : `value_${i} = compute(${i}, ${i + 1})`
      : i === 20
        ? 'Section heading with a somewhat longer title here'
        : `Line ${i} of page ${page} contains ordinary prose words and punctuation for layout analysis.`;
    const fontSize = i === 20 ? 18 : 10;
    lines.push({
      text,
      left: isCode && i > 24 ? 88 : 60,
      right: 60 + text.length * 4.6,
      top: baseTop + i * 14,
      bottom: baseTop + i * 14 + fontSize,
      height: fontSize,
      fontSize,
      column: 0,
      vertical: false,
      mono: false,
      bold: false,
      wideGaps: i === 12 || i === 13 ? 2 : 0,
      superSubRuns: [],
      verticalRuns: [],
    });
  }
  return lines;
}

function makeEntries(chapters: StoredChapter[]): ReaderEntry[] {
  const entries: ReaderEntry[] = [];
  for (const chapter of chapters) {
    for (const paragraph of chapter.paragraphs) {
      entries.push({ type: 'paragraph', paragraph });
    }
  }
  return entries;
}

function bench(name: string, iterations: number, fn: () => unknown): number {
  for (let i = 0; i < Math.max(2, Math.floor(iterations / 4)); i++) fn();
  const samples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    for (let j = 0; j < iterations; j++) fn();
    samples.push((performance.now() - start) / iterations);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  console.log(`${name.padEnd(46)} ${median.toFixed(3)} ms/op`);
  return median;
}

async function main() {
  const wasmPath = path.resolve(process.cwd(), 'src/wasm/goosh-core/goosh_core_bg.wasm');
  const bytes = fs.readFileSync(wasmPath);
  await initWasm({ module_or_path: bytes });

  const chapters = makeChapters();
  const chaptersJson = JSON.stringify(chapters);
  const defaultJson = JSON.stringify(settingsDefault);
  const filteredJson = JSON.stringify(settingsFiltered);
  const linesPages = Array.from({ length: 12 }, (_, i) => makeLines(i + 1));
  const outline: OutlineItem[] = chapters.map((c, i) => ({
    title: c.title,
    depth: 0,
    page: i + 1,
  }));
  const outlineJson = JSON.stringify(outline);
  const entries = makeEntries(chapters);
  const entriesJson = JSON.stringify(
    entries.map((e) => ({
      id: e.type === 'paragraph' ? e.paragraph.id : e.figure.id,
      isFigure: e.type === 'figure',
      kind: e.type === 'paragraph' ? e.paragraph.kind : 'body',
      text: e.type === 'paragraph' ? e.paragraph.text : '',
    })),
  );
  const paginationConfig = { fontSize: 19, lineHeight: 1.65, measure: 66 };
  const paginationJson = JSON.stringify(paginationConfig);
  const linesPerPage = computeLinesPerPage(paginationConfig);

  console.log('Workload: 8 chapters / 320 paragraphs, 12 pages / 432 lines');

  const tsUnits = bench('TS buildNarrationUnits (default)', 40, () =>
    buildNarrationUnits('book1', chapters, settingsDefault),
  );
  const wasmUnits = bench('WASM buildNarrationUnits (default, JSON)', 40, () =>
    JSON.parse(wasm.buildNarrationUnitsJson('book1', chaptersJson, defaultJson)),
  );
  const sameUnits =
    JSON.stringify(buildNarrationUnits('book1', chapters, settingsDefault)) ===
    JSON.stringify(JSON.parse(wasm.buildNarrationUnitsJson('book1', chaptersJson, defaultJson)));

  const tsUnitsFiltered = bench('TS buildNarrationUnits (filter)', 40, () =>
    buildNarrationUnits('book1', chapters, settingsFiltered),
  );
  const wasmUnitsFiltered = bench('WASM buildNarrationUnits (filter, JSON)', 40, () =>
    JSON.parse(wasm.buildNarrationUnitsJson('book1', chaptersJson, filteredJson)),
  );
  const wasmUnitsDirect = bench('WASM buildNarrationUnits (direct)', 40, () =>
    wasm.buildNarrationUnits('book1', chapters, settingsDefault),
  );
  const wasmUnitsFilteredDirect = bench('WASM buildNarrationUnits (filter, direct)', 40, () =>
    wasm.buildNarrationUnits('book1', chapters, settingsFiltered),
  );
  const sameFiltered =
    JSON.stringify(buildNarrationUnits('book1', chapters, settingsFiltered)) ===
    JSON.stringify(
      JSON.parse(wasm.buildNarrationUnitsJson('book1', chaptersJson, filteredJson)),
    );

  const flatParagraphs = chapters.flatMap((c) => c.paragraphs);
  const filterInputs = flatParagraphs.map((p) => ({ text: p.text, layout: p.layout ?? {} }));
  const filterBatchJson = JSON.stringify(
    flatParagraphs.map((p) => ({ text: p.text, layout: p.layout ?? {} })),
  );
  const tsFilter = bench('TS filterParagraphText x320', 30, () => {
    let changed = 0;
    for (const p of flatParagraphs) {
      const f = filterParagraphText(p.text, p.layout ?? {}, settingsFiltered);
      if (f.text !== p.text) changed++;
    }
    return changed;
  });
  const wasmFilterSingle = bench('WASM filterParagraphText x320 (per-call)', 30, () => {
    let changed = 0;
    for (const p of flatParagraphs) {
      const f = JSON.parse(
        wasm.filterParagraphTextJson(p.text, JSON.stringify(p.layout ?? {}), filteredJson),
      );
      if (f.text !== p.text) changed++;
    }
    return changed;
  });
  const wasmFilterBatch = bench('WASM filterParagraphsBatch x320 (JSON)', 30, () =>
    JSON.parse(wasm.filterParagraphsBatchJson(filterBatchJson, filteredJson)),
  );
  const wasmFilterTextBatch = bench('WASM filterParagraphsTextBatch x320 (JSON)', 30, () =>
    JSON.parse(
      wasm.filterParagraphsTextBatchJson(
        JSON.stringify(filterInputs),
        filteredJson,
      ),
    ),
  );
  bench('WASM filterParagraphsTextBatch x320 (direct)', 30, () =>
    wasm.filterParagraphsTextBatch(filterInputs, settingsFiltered),
  );
  bench('WASM filterParagraphTextOnly x320 (direct)', 30, () => {
    let changed = 0;
    for (const p of flatParagraphs) {
      const text = wasm.filterParagraphTextOnly(p.text, p.layout ?? {}, settingsFiltered);
      if (text !== p.text) changed++;
    }
    return changed;
  });

  const statsJson = JSON.stringify({ medianFontSize: 10, medianSpacing: 14 });
  const tsLayout = bench('TS layoutPageBlocks x12', 20, () => {
    const out: ExtractedBlock[] = [];
    linesPages.forEach((lines, i) => {
      out.push(...layoutPageBlocks(lines, i + 1, 600, 800, { medianFontSize: 10, medianSpacing: 14 }));
    });
    return out;
  });
  const wasmLayout = bench('WASM layoutPageBlocks x12 (JSON)', 20, () => {
    const out: unknown[] = [];
    linesPages.forEach((lines, i) => {
      out.push(
        ...JSON.parse(
          wasm.layoutPageBlocksJson(JSON.stringify(lines), i + 1, 600, 800, statsJson),
        ),
      );
    });
    return out;
  });
  const layoutStats = { medianFontSize: 10, medianSpacing: 14 };
  const wasmLayoutDirect = bench('WASM layoutPageBlocks x12 (direct)', 20, () => {
    const out: unknown[] = [];
    linesPages.forEach((lines, i) => {
      out.push(...wasm.layoutPageBlocks(lines, i + 1, 600, 800, layoutStats));
    });
    return out;
  });
  const tsBlocks = linesPages.flatMap((lines, i) =>
    layoutPageBlocks(lines, i + 1, 600, 800, { medianFontSize: 10, medianSpacing: 14 }),
  );
  const wasmBlocks = linesPages.flatMap((lines, i) =>
    JSON.parse(wasm.layoutPageBlocksJson(JSON.stringify(lines), i + 1, 600, 800, statsJson)),
  );
  const blocksJson = JSON.stringify(tsBlocks);

  const tsClassify = bench('TS classifyStructural x400 blocks', 40, () =>
    classifyStructural(tsBlocks, 12),
  );
  const wasmClassify = bench('WASM classifyStructural x400 (JSON)', 40, () =>
    JSON.parse(wasm.classifyStructuralJson(blocksJson, 12)),
  );
  const wasmClassifyDirect = bench('WASM classifyStructural x400 (direct)', 40, () =>
    wasm.classifyStructural(tsBlocks, 12),
  );
  const tsStructure = bench('TS buildStructure', 30, () => buildStructure(tsBlocks, outline, 'book1'));
  const wasmStructure = bench('WASM buildStructure (JSON)', 30, () =>
    JSON.parse(wasm.buildStructureJson(blocksJson, outlineJson, 'book1')),
  );
  const wasmStructureDirect = bench('WASM buildStructure (direct)', 30, () =>
    wasm.buildStructure(tsBlocks, outline, 'book1'),
  );

  const tsPaginate = bench('TS paginateEntries x320 entries', 60, () =>
    paginateEntries(entries, paginationConfig, linesPerPage),
  );
  const wasmPaginate = bench('WASM paginateEntries (JSON)', 60, () =>
    JSON.parse(wasm.paginateEntriesJson(entriesJson, paginationJson, linesPerPage)),
  );

  console.log(
    `\nResults:
narration default:  TS ${tsUnits.toFixed(3)} -> JSON ${wasmUnits.toFixed(3)} / direct ${wasmUnitsDirect.toFixed(3)} ms (${(tsUnits / wasmUnitsDirect).toFixed(2)}x) identical=${sameUnits}
narration filtered: TS ${tsUnitsFiltered.toFixed(3)} -> JSON ${wasmUnitsFiltered.toFixed(3)} / direct ${wasmUnitsFilteredDirect.toFixed(3)} ms (${(tsUnitsFiltered / wasmUnitsFilteredDirect).toFixed(2)}x) identical=${sameFiltered}
filter per-call:    TS ${tsFilter.toFixed(3)} -> JSON ${wasmFilterSingle.toFixed(3)} ms (${(tsFilter / wasmFilterSingle).toFixed(2)}x)
filter batch:       TS ${tsFilter.toFixed(3)} -> JSON ${wasmFilterBatch.toFixed(3)} / text-batch JSON ${wasmFilterTextBatch.toFixed(3)} ms (${(tsFilter / wasmFilterTextBatch).toFixed(2)}x)
layout per page:    TS ${tsLayout.toFixed(3)} -> JSON ${wasmLayout.toFixed(3)} / direct ${wasmLayoutDirect.toFixed(3)} ms (${(tsLayout / wasmLayoutDirect).toFixed(2)}x) identical=${JSON.stringify(tsBlocks) === JSON.stringify(wasmBlocks)}
classify:           TS ${tsClassify.toFixed(3)} -> JSON ${wasmClassify.toFixed(3)} / direct ${wasmClassifyDirect.toFixed(3)} ms (${(tsClassify / wasmClassifyDirect).toFixed(2)}x)
structure:          TS ${tsStructure.toFixed(3)} -> JSON ${wasmStructure.toFixed(3)} / direct ${wasmStructureDirect.toFixed(3)} ms (${(tsStructure / wasmStructureDirect).toFixed(2)}x)
paginate:           TS ${tsPaginate.toFixed(3)} -> JSON ${wasmPaginate.toFixed(3)} ms (${(tsPaginate / wasmPaginate).toFixed(2)}x)`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
