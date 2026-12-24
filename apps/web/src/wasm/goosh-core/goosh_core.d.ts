/* tslint:disable */
/* eslint-disable */

export function buildNarrationUnits(document_id: string, chapters: any, settings: any): any;

export function buildNarrationUnitsJson(document_id: string, chapters_json: string, settings_json: string): string;

export function buildStructure(blocks: any, outline: any, document_id: string): any;

export function buildStructureJson(blocks_json: string, outline_json: string, document_id: string): string;

export function classifyStructural(blocks: any, page_count: number): any;

export function classifyStructuralJson(blocks_json: string, page_count: number): string;

export function contentHashHex(bytes: Uint8Array | number[]): string;

export function filterParagraphText(text: string, layout: any, settings: any): any;

export function filterParagraphTextJson(text: string, layout_json: string, settings_json: string): string;

/**
 * Text-only single paragraph filter used by reader summaries.
 */
export function filterParagraphTextOnly(text: string, layout: any, settings: any): string;

export function filterParagraphsBatchJson(paragraphs_json: string, settings_json: string): string;

export function filterParagraphsTextBatch(paragraphs: any, settings: any): any;

/**
 * Text-only batch filter for UI summaries: avoids serializing offset runs.
 */
export function filterParagraphsTextBatchJson(paragraphs_json: string, settings_json: string): string;

export function findInlineCodeRunsJson(text: string): string;

export function fnv1a32(input: string): number;

export function layoutPageBlocks(lines: any, page_number: number, page_width: number, page_height: number, stats: any): any;

export function layoutPageBlocksJson(lines_json: string, page_number: number, page_width: number, page_height: number, stats_json: string): string;

export function paginateEntriesJson(entries_json: string, settings_json: string, lines_per_page: number): string;

export function searchNormalizedJson(text: string, query: string): string;

export function searchParagraphs(paragraphs: any, query: string, chapter_titles: any, limit: number): any;

export function searchParagraphsJson(paragraphs_json: string, query: string, chapter_titles_json: string, limit: number): string;

export function syncChangeSetJson(local_json: string, remote_json: string): string;

export function ttsCacheKey(provider_id: string, model_id: string, voice_id: string | null | undefined, text: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly buildNarrationUnits: (a: number, b: number, c: any, d: any) => [number, number, number];
    readonly buildNarrationUnitsJson: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly buildStructure: (a: any, b: any, c: number, d: number) => [number, number, number];
    readonly buildStructureJson: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly classifyStructural: (a: any, b: number) => [number, number, number];
    readonly classifyStructuralJson: (a: number, b: number, c: number) => [number, number];
    readonly contentHashHex: (a: number, b: number) => [number, number];
    readonly filterParagraphText: (a: number, b: number, c: any, d: any) => [number, number, number];
    readonly filterParagraphTextJson: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly filterParagraphTextOnly: (a: number, b: number, c: any, d: any) => [number, number, number, number];
    readonly filterParagraphsBatchJson: (a: number, b: number, c: number, d: number) => [number, number];
    readonly filterParagraphsTextBatch: (a: any, b: any) => [number, number, number];
    readonly filterParagraphsTextBatchJson: (a: number, b: number, c: number, d: number) => [number, number];
    readonly findInlineCodeRunsJson: (a: number, b: number) => [number, number];
    readonly fnv1a32: (a: number, b: number) => number;
    readonly layoutPageBlocks: (a: any, b: number, c: number, d: number, e: any) => [number, number, number];
    readonly layoutPageBlocksJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly paginateEntriesJson: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly searchNormalizedJson: (a: number, b: number, c: number, d: number) => [number, number];
    readonly searchParagraphs: (a: any, b: number, c: number, d: any, e: number) => [number, number, number];
    readonly searchParagraphsJson: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number];
    readonly syncChangeSetJson: (a: number, b: number, c: number, d: number) => [number, number];
    readonly ttsCacheKey: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
