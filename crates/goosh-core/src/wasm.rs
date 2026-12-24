//! WASM bindings (`--features wasm`). JSON strings keep the boundary small and
//! keep the native crate free of JS-specific types.

#![cfg(feature = "wasm")]

use std::collections::HashMap;

use serde::Deserialize;
use serde_wasm_bindgen::from_value;
use wasm_bindgen::prelude::*;

use crate::chunking::{
    build_narration_units, paginate_entries, PaginationEntry, ReaderPaginationSettings,
};
use crate::code_detection::find_inline_code_runs;
use crate::extraction::{
    build_structure, classify_structural, layout_page_blocks, ExtractedBlock, LayoutLine,
    OutlineItem, PageLayoutStats,
};
use crate::hash::{fnv1a32 as fnv1a32_impl, sha256_hex, tts_cache_key as tts_cache_key_impl};
use crate::search::{search_normalized, search_paragraphs};
use crate::sync::{compute_change_set, LocalSyncState, RemoteSyncPull};
use crate::text_filter::{filter_paragraph_text, filter_paragraph_text_only};
use crate::types::{
    FilteredParagraphText, Paragraph, ParagraphLayout, StoredChapter, TextFilterSettings,
};

fn dump<T: serde::Serialize>(value: &T, fallback: &str) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| fallback.to_string())
}

#[derive(Deserialize)]
struct FilterParagraphInput {
    #[serde(default)]
    text: String,
    #[serde(default)]
    layout: ParagraphLayout,
}

#[wasm_bindgen(js_name = filterParagraphTextJson)]
pub fn filter_paragraph_text_json(text: &str, layout_json: &str, settings_json: &str) -> String {
    let layout: ParagraphLayout = serde_json::from_str(layout_json).unwrap_or_default();
    let settings: TextFilterSettings = serde_json::from_str(settings_json).unwrap_or_default();
    let result: FilteredParagraphText = filter_paragraph_text(text, &layout, &settings);
    dump(&result, "{}")
}

/// Text-only batch filter for UI summaries: avoids serializing offset runs.
#[wasm_bindgen(js_name = filterParagraphsTextBatchJson)]
pub fn filter_paragraphs_text_batch_json(paragraphs_json: &str, settings_json: &str) -> String {
    let inputs: Vec<FilterParagraphInput> = match serde_json::from_str(paragraphs_json) {
        Ok(value) => value,
        Err(_) => return "[]".to_string(),
    };
    let settings: TextFilterSettings = serde_json::from_str(settings_json).unwrap_or_default();
    let results: Vec<String> = inputs
        .iter()
        .map(|input| filter_paragraph_text_only(&input.text, &input.layout, &settings))
        .collect();
    dump(&results, "[]")
}

#[wasm_bindgen(js_name = filterParagraphsBatchJson)]
pub fn filter_paragraphs_batch_json(paragraphs_json: &str, settings_json: &str) -> String {
    let inputs: Vec<FilterParagraphInput> = match serde_json::from_str(paragraphs_json) {
        Ok(value) => value,
        Err(_) => return "[]".to_string(),
    };
    let settings: TextFilterSettings = serde_json::from_str(settings_json).unwrap_or_default();
    let results: Vec<FilteredParagraphText> = inputs
        .iter()
        .map(|input| filter_paragraph_text(&input.text, &input.layout, &settings))
        .collect();
    dump(&results, "[]")
}

#[wasm_bindgen(js_name = buildNarrationUnitsJson)]
pub fn build_narration_units_json(
    document_id: &str,
    chapters_json: &str,
    settings_json: &str,
) -> String {
    let chapters: Vec<StoredChapter> = match serde_json::from_str(chapters_json) {
        Ok(value) => value,
        Err(_) => return "[]".to_string(),
    };
    let settings: TextFilterSettings = serde_json::from_str(settings_json).unwrap_or_default();
    let units = build_narration_units(document_id, &chapters, &settings);
    dump(&units, "[]")
}

#[wasm_bindgen(js_name = layoutPageBlocksJson)]
pub fn layout_page_blocks_json(
    lines_json: &str,
    page_number: i32,
    page_width: f64,
    page_height: f64,
    stats_json: &str,
) -> String {
    let lines: Vec<LayoutLine> = match serde_json::from_str(lines_json) {
        Ok(value) => value,
        Err(_) => return "[]".to_string(),
    };
    let stats: PageLayoutStats = serde_json::from_str(stats_json).unwrap_or_default();
    let blocks = layout_page_blocks(&lines, page_number, page_width, page_height, stats);
    dump(&blocks, "[]")
}

#[wasm_bindgen(js_name = classifyStructuralJson)]
pub fn classify_structural_json(blocks_json: &str, page_count: usize) -> String {
    let blocks: Vec<ExtractedBlock> = match serde_json::from_str(blocks_json) {
        Ok(value) => value,
        Err(_) => return "[]".to_string(),
    };
    let categories = classify_structural(&blocks, page_count);
    dump(&categories, "[]")
}

#[wasm_bindgen(js_name = buildStructureJson)]
pub fn build_structure_json(blocks_json: &str, outline_json: &str, document_id: &str) -> String {
    let blocks: Vec<ExtractedBlock> = match serde_json::from_str(blocks_json) {
        Ok(value) => value,
        Err(_) => return "{}".to_string(),
    };
    let outline: Vec<OutlineItem> = serde_json::from_str(outline_json).unwrap_or_default();
    let structure = build_structure(&blocks, &outline, document_id);
    dump(&structure, "{}")
}

#[wasm_bindgen(js_name = findInlineCodeRunsJson)]
pub fn find_inline_code_runs_json(text: &str) -> String {
    dump(&find_inline_code_runs(text), "[]")
}

#[wasm_bindgen(js_name = searchParagraphsJson)]
pub fn search_paragraphs_json(
    paragraphs_json: &str,
    query: &str,
    chapter_titles_json: &str,
    limit: usize,
) -> String {
    let paragraphs: Vec<Paragraph> = match serde_json::from_str(paragraphs_json) {
        Ok(value) => value,
        Err(_) => return "{}".to_string(),
    };
    let chapter_titles: HashMap<String, String> =
        serde_json::from_str(chapter_titles_json).unwrap_or_default();
    dump(
        &search_paragraphs(&paragraphs, query, &chapter_titles, limit),
        "{}",
    )
}

#[wasm_bindgen(js_name = searchNormalizedJson)]
pub fn search_normalized_json(text: &str, query: &str) -> String {
    let matches: Vec<serde_json::Value> = search_normalized(text, query)
        .into_iter()
        .map(|(start, end)| serde_json::json!({"start": start, "end": end}))
        .collect();
    dump(&matches, "[]")
}

#[wasm_bindgen(js_name = paginateEntriesJson)]
pub fn paginate_entries_json(
    entries_json: &str,
    settings_json: &str,
    lines_per_page: usize,
) -> String {
    let entries: Vec<PaginationEntry> = match serde_json::from_str(entries_json) {
        Ok(value) => value,
        Err(_) => return "[]".to_string(),
    };
    let settings: ReaderPaginationSettings =
        serde_json::from_str(settings_json).unwrap_or_default();
    dump(&paginate_entries(&entries, &settings, lines_per_page), "[]")
}

#[wasm_bindgen(js_name = syncChangeSetJson)]
pub fn sync_change_set_json(local_json: &str, remote_json: &str) -> String {
    let local: LocalSyncState = match serde_json::from_str(local_json) {
        Ok(value) => value,
        Err(_) => return "{}".to_string(),
    };
    let remote: RemoteSyncPull = match serde_json::from_str(remote_json) {
        Ok(value) => value,
        Err(_) => return "{}".to_string(),
    };
    dump(&compute_change_set(&local, &remote), "{}")
}

// ---- Direct JS object boundary (serde-wasm-bindgen) -----------------------

fn to_js<T: serde::Serialize>(value: &T) -> Result<JsValue, JsValue> {
    serde_wasm_bindgen::to_value(value).map_err(|e| JsValue::from_str(&e.to_string()))
}

fn from_js<T: serde::de::DeserializeOwned>(value: JsValue) -> Result<T, JsValue> {
    from_value(value).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen(js_name = filterParagraphText)]
pub fn filter_paragraph_text_js(
    text: &str,
    layout: JsValue,
    settings: JsValue,
) -> Result<JsValue, JsValue> {
    let layout: ParagraphLayout = if layout.is_undefined() || layout.is_null() {
        ParagraphLayout::default()
    } else {
        from_js(layout)?
    };
    let settings: TextFilterSettings = from_js(settings)?;
    to_js(&filter_paragraph_text(text, &layout, &settings))
}

/// Text-only single paragraph filter used by reader summaries.
#[wasm_bindgen(js_name = filterParagraphTextOnly)]
pub fn filter_paragraph_text_only_js(
    text: &str,
    layout: JsValue,
    settings: JsValue,
) -> Result<String, JsValue> {
    let layout: ParagraphLayout = if layout.is_undefined() || layout.is_null() {
        ParagraphLayout::default()
    } else {
        from_js(layout)?
    };
    let settings: TextFilterSettings = from_js(settings)?;
    Ok(filter_paragraph_text_only(text, &layout, &settings))
}

#[wasm_bindgen(js_name = filterParagraphsTextBatch)]
pub fn filter_paragraphs_text_batch_js(
    paragraphs: JsValue,
    settings: JsValue,
) -> Result<JsValue, JsValue> {
    let inputs: Vec<FilterParagraphInput> = from_js(paragraphs)?;
    let settings: TextFilterSettings = from_js(settings)?;
    let results: Vec<String> = inputs
        .iter()
        .map(|input| filter_paragraph_text_only(&input.text, &input.layout, &settings))
        .collect();
    to_js(&results)
}

#[wasm_bindgen(js_name = buildNarrationUnits)]
pub fn build_narration_units_js(
    document_id: &str,
    chapters: JsValue,
    settings: JsValue,
) -> Result<JsValue, JsValue> {
    let chapters: Vec<StoredChapter> = from_js(chapters)?;
    let settings: TextFilterSettings = from_js(settings)?;
    to_js(&build_narration_units(document_id, &chapters, &settings))
}

#[wasm_bindgen(js_name = layoutPageBlocks)]
pub fn layout_page_blocks_js(
    lines: JsValue,
    page_number: i32,
    page_width: f64,
    page_height: f64,
    stats: JsValue,
) -> Result<JsValue, JsValue> {
    let lines: Vec<LayoutLine> = from_js(lines)?;
    let stats: PageLayoutStats = from_js(stats)?;
    to_js(&layout_page_blocks(
        &lines,
        page_number,
        page_width,
        page_height,
        stats,
    ))
}

#[wasm_bindgen(js_name = classifyStructural)]
pub fn classify_structural_js(blocks: JsValue, page_count: usize) -> Result<JsValue, JsValue> {
    let blocks: Vec<ExtractedBlock> = from_js(blocks)?;
    to_js(&classify_structural(&blocks, page_count))
}

#[wasm_bindgen(js_name = buildStructure)]
pub fn build_structure_js(
    blocks: JsValue,
    outline: JsValue,
    document_id: &str,
) -> Result<JsValue, JsValue> {
    let blocks: Vec<ExtractedBlock> = from_js(blocks)?;
    let outline: Vec<OutlineItem> = from_js(outline)?;
    to_js(&build_structure(&blocks, &outline, document_id))
}

#[wasm_bindgen(js_name = searchParagraphs)]
pub fn search_paragraphs_js(
    paragraphs: JsValue,
    query: &str,
    chapter_titles: JsValue,
    limit: usize,
) -> Result<JsValue, JsValue> {
    let paragraphs: Vec<Paragraph> = from_js(paragraphs)?;
    let chapter_titles: HashMap<String, String> = from_js(chapter_titles)?;
    to_js(&search_paragraphs(
        &paragraphs,
        query,
        &chapter_titles,
        limit,
    ))
}

#[wasm_bindgen(js_name = ttsCacheKey)]
pub fn tts_cache_key(
    provider_id: &str,
    model_id: &str,
    voice_id: Option<String>,
    text: &str,
) -> String {
    tts_cache_key_impl(provider_id, model_id, voice_id.as_deref(), text)
}

#[wasm_bindgen(js_name = fnv1a32)]
pub fn fnv1a32(input: &str) -> u32 {
    fnv1a32_impl(input)
}

#[wasm_bindgen(js_name = contentHashHex)]
pub fn content_hash_hex(bytes: &[u8]) -> String {
    sha256_hex(bytes)
}
