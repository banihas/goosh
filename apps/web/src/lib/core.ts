import type {
  NarrationUnit,
  ParagraphLayout,
  StoredChapter,
  TextFilterSettings,
} from '../types';
import type * as CoreBindings from '../wasm/goosh-core/goosh_core';
import type { FilteredParagraphText } from './textFilter';
import { buildNarrationUnits as buildNarrationUnitsTs } from './narration';
import {
  filterParagraphText as filterParagraphTextTs,
  summarizeTextFilter,
} from './textFilter';

type CoreModule = typeof CoreBindings;

let core: CoreModule | null = null;
let initPromise: Promise<boolean> | null = null;

/**
 * Lazily loads the goosh-core WASM module. Never blocks first render; callers
 * use the TypeScript fallback until this resolves. Failures are swallowed so a
 * missing/blocked wasm asset leaves the app fully functional.
 */
export function initCore(): Promise<boolean> {
  if (core) return Promise.resolve(true);
  if (!initPromise) {
    initPromise = import('../wasm/goosh-core/goosh_core')
      .then(async (mod) => {
        await mod.default();
        core = mod;
        if (typeof document !== 'undefined') {
          document.documentElement.dataset.gooshCore = 'wasm';
        }
        return true;
      })
      .catch(() => {
        core = null;
        if (typeof document !== 'undefined') {
          document.documentElement.dataset.gooshCore = 'fallback';
        }
        return false;
      });
  }
  return initPromise;
}

export function isCoreReady(): boolean {
  return core !== null;
}

/**
 * Builds narration units. The WASM path is measurably faster once any Text
 * Filter toggle is active (bracket/URL/structural filtering + offset mapping);
 * for the default all-off filter the TypeScript splitter is faster because the
 * WASM JSON boundary outweighs the work, so that stays in TS.
 */
export function buildNarrationUnits(
  documentId: string,
  chapters: StoredChapter[],
  settings: TextFilterSettings,
): NarrationUnit[] {
  if (core && !summarizeTextFilter(settings).isDefault) {
    try {
      const parsed: unknown = JSON.parse(
        core.buildNarrationUnitsJson(
          documentId,
          JSON.stringify(chapters),
          JSON.stringify(settings),
        ),
      );
      if (Array.isArray(parsed)) return parsed as NarrationUnit[];
    } catch {
      // Fall back to the TypeScript implementation.
    }
  }
  return buildNarrationUnitsTs(documentId, chapters, settings);
}

/** Filters one paragraph and returns only the filtered text (reader summaries). */
export function filterParagraphTextOnly(
  text: string,
  layout: ParagraphLayout,
  settings: TextFilterSettings,
): string {
  if (core) {
    try {
      return core.filterParagraphTextOnly(text, layout, settings);
    } catch {
      // Fall back below.
    }
  }
  return filterParagraphTextTs(text, layout, settings).text;
}

export interface ParagraphFilterBatchInput {
  text: string;
  layout?: ParagraphLayout;
}

/**
 * Filters many paragraphs with the same settings and returns filtered text in
 * order. JSON string boundary wins here because the batch output carries only
 * text (no offset-run arrays): ~2.5x faster than the TS loop in the benchmark.
 */
export function filterParagraphTextsBatch(
  paragraphs: ParagraphFilterBatchInput[],
  settings: TextFilterSettings,
): string[] {
  if (core) {
    try {
      const payload = paragraphs.map((p) => ({
        text: p.text,
        layout: p.layout ?? {},
      }));
      const parsed: unknown = JSON.parse(
        core.filterParagraphsTextBatchJson(
          JSON.stringify(payload),
          JSON.stringify(settings),
        ),
      );
      if (Array.isArray(parsed)) return parsed as string[];
    } catch {
      // Fall back to the TypeScript implementation.
    }
  }
  const result: string[] = [];
  for (const paragraph of paragraphs) {
    result.push(
      filterParagraphTextTs(paragraph.text, paragraph.layout ?? {}, settings).text,
    );
  }
  return result;
}

/** Full filtered paragraph result (text + filtered/original runs). */
export function filterParagraphText(
  text: string,
  layout: ParagraphLayout,
  settings: TextFilterSettings,
): FilteredParagraphText {
  if (core) {
    try {
      return core.filterParagraphText(text, layout, settings) as FilteredParagraphText;
    } catch {
      // Fall back below.
    }
  }
  return filterParagraphTextTs(text, layout, settings);
}
