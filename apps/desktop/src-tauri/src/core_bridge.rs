//! Native bridge into the shared `goosh-core` crate.
//!
//! The desktop backend reuses `goosh-core` for the same pure transforms the
//! web app runs through WASM: text filtering, speech chunking, cache keys,
//! content hashing, search, backup validation and annotation export.

use std::collections::HashMap;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use goosh_core::chunking::split_speech_utterances;
use goosh_core::export::{
    build_annotation_html, build_annotation_json, build_annotation_markdown,
    build_annotation_plain_text, parse_backup_json, AnnotationExportData, AnnotationExportOptions,
};
use goosh_core::hash::{narration_cache_key, sha256_hex};
use goosh_core::search::{search_book_sorted, BookSearchResult};
use goosh_core::text_filter::{
    decode_text_filter, filter_paragraph_text_only, normalize_text_filter,
};
use goosh_core::types::{Paragraph, ParagraphLayout};

/// Cache key for a native speech clip. Native audio bakes speed/pitch into the
/// synthesized WAV, so the extended v2 narration key from `goosh-core` is used.
pub fn native_tts_cache_key(text: &str, voice_id: Option<&str>, rate: f64, pitch: f64) -> String {
    narration_cache_key("system", "native", voice_id, rate, pitch, text)
}

pub fn content_sha256(bytes: &[u8]) -> String {
    sha256_hex(bytes)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChunkRange {
    pub start: usize,
    pub end: usize,
}

pub fn filter_text(text: &str, layout: Option<Value>, settings: Value) -> Result<String, String> {
    let mut settings = decode_text_filter(&settings);
    normalize_text_filter(&mut settings);
    let layout: ParagraphLayout = match layout {
        Some(Value::Null) | None => ParagraphLayout::default(),
        Some(value) => {
            serde_json::from_value(value).map_err(|e| format!("invalid paragraph layout: {e}"))?
        }
    };
    Ok(filter_paragraph_text_only(text, &layout, &settings))
}

pub fn chunk_speech(text: &str, max_chars: usize) -> Vec<ChunkRange> {
    let limit = if max_chars == 0 { 180 } else { max_chars };
    split_speech_utterances(text, limit)
        .into_iter()
        .map(|range| ChunkRange {
            start: range.start,
            end: range.end,
        })
        .collect()
}

pub fn search_paragraphs(
    paragraphs: Value,
    chapter_titles: HashMap<String, String>,
    query: &str,
    limit: usize,
) -> Result<BookSearchResult, String> {
    let paragraphs: Vec<Paragraph> =
        serde_json::from_value(paragraphs).map_err(|e| format!("invalid paragraphs: {e}"))?;
    Ok(search_book_sorted(
        &paragraphs,
        query,
        &chapter_titles,
        limit,
    ))
}

pub fn export_annotations(
    data: &AnnotationExportData,
    format: &str,
    options: AnnotationExportOptions,
) -> Result<String, String> {
    match format {
        "markdown" | "md" => Ok(build_annotation_markdown(data, options)),
        "json" => Ok(build_annotation_json(data, options)),
        "plainText" | "plain" | "text" => Ok(build_annotation_plain_text(data, options)),
        "html" => Ok(build_annotation_html(data, options)),
        other => Err(format!("unsupported annotation export format `{other}`")),
    }
}

pub fn validate_backup(raw: &str) -> Value {
    let parsed = parse_backup_json(raw);
    serde_json::json!({
        "valid": parsed.valid,
        "errors": parsed.errors,
        "totalRecords": parsed.total_records,
    })
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    base64::engine::general_purpose::STANDARD
        .decode(input.as_bytes())
        .map_err(|e| format!("invalid base64 payload: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn native_cache_key_matches_goosh_core_v2_format() {
        let key = native_tts_cache_key("Hello", Some("Samantha"), 1.0, 0.0);
        let expected = narration_cache_key("system", "native", Some("Samantha"), 1.0, 0.0, "Hello");
        assert_eq!(key, expected);
        assert_ne!(
            key,
            native_tts_cache_key("Hello", Some("Samantha"), 1.5, 0.0)
        );
        assert_ne!(key, native_tts_cache_key("Hello", Some("Alex"), 1.0, 0.0));
    }

    #[test]
    fn content_hash_matches_sha256_vector() {
        assert_eq!(
            content_sha256(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn filter_text_uses_shared_text_filter() {
        let settings = json!({ "skipRoundBrackets": true });
        let filtered = filter_text("Hello (aside) world", None, settings.clone()).unwrap();
        assert_eq!(filtered, "Hello world");
        let untouched = filter_text("Hello (aside) world", None, json!({})).unwrap();
        assert_eq!(untouched, "Hello (aside) world");
        assert!(filter_text("x", Some(json!({ "bounds": "not-an-array" })), settings).is_err());
    }

    #[test]
    fn chunk_speech_reports_utf16_ranges() {
        let ranges = chunk_speech("One. Two.", 180);
        assert_eq!(ranges.len(), 1);
        assert_eq!(ranges[0], ChunkRange { start: 0, end: 9 });
        let long = "Sentence one is here. Sentence two is here. Sentence three is here.";
        let ranges = chunk_speech(long, 30);
        assert!(ranges.len() >= 2);
        assert!(ranges
            .iter()
            .all(|r| r.start < r.end && r.end <= long.len()));
        assert_eq!(ranges[0].start, 0);
    }

    #[test]
    fn search_finds_sorted_paragraph_matches() {
        let paragraphs = json!([
            {"id": "p2", "bookId": "b1", "chapterId": "c1", "orderIndex": 2, "kind": "body", "text": "The harbor was quiet."},
            {"id": "p1", "bookId": "b1", "chapterId": "c1", "orderIndex": 1, "kind": "body", "text": "A quiet harbor at dawn."}
        ]);
        let mut titles = HashMap::new();
        titles.insert("c1".to_string(), "Chapter One".to_string());
        let result = search_paragraphs(paragraphs, titles, "harbor", 10).unwrap();
        assert_eq!(result.total_count, 2);
        assert_eq!(result.matches[0].paragraph_id, "p1");
        assert_eq!(result.matches[1].paragraph_id, "p2");
        assert!(search_paragraphs(json!("bad"), HashMap::new(), "x", 1).is_err());
    }

    #[test]
    fn export_annotations_formats_all_variants() {
        let data: AnnotationExportData = serde_json::from_value(json!({
            "bookTitle": "The Quiet Harbor",
            "bookAuthor": "Ada Reader",
            "exportedAt": "2026-12-21T00:00:00Z",
            "highlights": [{
                "id": "h1",
                "chapterTitle": "Chapter One",
                "paragraphId": "p1",
                "startOffset": 0,
                "endOffset": 5,
                "text": "Hello",
                "createdAt": "2026-12-21T00:00:00Z"
            }],
            "notes": [],
            "bookmarks": [],
            "imageHighlights": [],
            "readingPosition": null,
            "listeningPosition": null
        }))
        .unwrap();
        let options = AnnotationExportOptions::default();
        let md = export_annotations(&data, "markdown", options).unwrap();
        assert!(md.contains("# The Quiet Harbor"));
        assert!(md.contains("Hello"));
        let text = export_annotations(&data, "plainText", options).unwrap();
        assert!(text.contains("The Quiet Harbor"));
        let html = export_annotations(&data, "html", options).unwrap();
        assert!(html.contains("<html"));
        let json_out = export_annotations(&data, "json", options).unwrap();
        let parsed: Value = serde_json::from_str(&json_out).unwrap();
        assert_eq!(parsed["format"], "goosh.annotations");
        assert!(export_annotations(&data, "pdf", options).is_err());
    }

    #[test]
    fn validates_backup_json_with_shared_parser() {
        let invalid = validate_backup("not json");
        assert_eq!(invalid["valid"], false);
        assert!(invalid["errors"].as_array().unwrap().len() == 1);
    }

    #[test]
    fn decodes_base64_payloads() {
        assert_eq!(decode_base64("aGVsbG8=").unwrap(), b"hello");
        assert!(decode_base64("!!").is_err());
    }
}
