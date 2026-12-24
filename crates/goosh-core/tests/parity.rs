//! Parity tests against fixtures generated from the TypeScript web client
//! (`apps/web/scripts/gen-core-fixtures.ts`, commit b502ed4).

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;

use goosh_core::chunking::{build_narration_units, sentence_ranges_for_paragraph};
use goosh_core::chunking::{
    compute_lines_per_page, estimate_entry_lines, paginate_entries, PaginationEntry,
    ReaderPaginationSettings,
};
use goosh_core::code_detection::{
    code_blocks_continue_across_pages, find_inline_code_runs, is_comment_line,
    is_likely_code_block, is_likely_code_line, line_score, CodeLineInfo,
};
use goosh_core::extraction::{
    build_description, build_lines, build_structure, classify_structural, compute_layout_stats,
    estimated_font_size, flatten_outline_tree, is_caption_text, layout_page_blocks,
    normalize_running_text, order_lines_by_columns, remove_running_headers_footers, ExtractedBlock,
    LayoutLine, OutlineItem, OutlineNode, PageLayoutStats, TextFragment,
};
use goosh_core::hash::{fnv1a32, fnv_content_hash, sha256_hex, tts_cache_key};
use goosh_core::text_filter::{
    decode_text_filter, filter_paragraph_text, filtered_offset_for_original, normalize_text_filter,
    original_range, original_ranges, summarize_text_filter,
};
use goosh_core::types::{
    FilteredParagraphText, NarrationUnit, ParagraphLayout, StoredChapter, TextFilterSettings,
};
use serde::de::DeserializeOwned;
use serde_json::Value;

fn fixture(name: &str) -> Value {
    let mut path = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    path.push("tests");
    path.push("fixtures");
    path.push(name);
    let raw = fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {path:?}: {e}"));
    serde_json::from_str(&raw).expect("valid fixture json")
}

fn from_value<T: DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).expect("deserialize fixture input")
}

fn to_value<T: serde::Serialize>(value: &T) -> Value {
    serde_json::to_value(value).expect("serialize output")
}

fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => false,
        },
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(a, b)| json_eq(a, b))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).is_some_and(|other| json_eq(v, other)))
        }
        _ => false,
    }
}

fn assert_json_eq(actual: &Value, expected: &Value, context: &str) {
    if !json_eq(actual, expected) {
        panic!(
            "{context} mismatch\nactual: {}\nexpected: {}",
            serde_json::to_string_pretty(actual).unwrap(),
            serde_json::to_string_pretty(expected).unwrap()
        );
    }
}

#[test]
fn text_filter_parity() {
    let data = fixture("text_filter.json");
    for case in data["decodeCases"].as_array().unwrap() {
        let decoded = decode_text_filter(&case["raw"]);
        assert_json_eq(&to_value(&decoded), &case["decoded"], "decodeTextFilter");
    }
    for case in data["normalizeCases"].as_array().unwrap() {
        let mut input: TextFilterSettings = from_value(&case["input"]);
        normalize_text_filter(&mut input);
        assert_json_eq(
            &to_value(&input),
            &case["normalized"],
            "normalizeTextFilter",
        );
        let summary = summarize_text_filter(&input);
        assert_json_eq(&to_value(&summary), &case["summary"], "summarizeTextFilter");
    }
    for case in data["filterCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let text = case["text"].as_str().unwrap();
        let layout: ParagraphLayout = from_value(&case["layout"]);
        let settings: TextFilterSettings = from_value(&case["settings"]);
        let filtered = filter_paragraph_text(text, &layout, &settings);
        assert_json_eq(
            &to_value(&filtered),
            &case["filtered"],
            &format!("filterParagraphText[{name}]"),
        );
        let expected_filtered: FilteredParagraphText = from_value(&case["filtered"]);
        for query in case["queries"].as_array().unwrap() {
            let start = query["filteredStart"].as_u64().unwrap() as usize;
            let end = query["filteredEnd"].as_u64().unwrap() as usize;
            let ranges: Vec<Value> = original_ranges(&expected_filtered, start, end)
                .into_iter()
                .map(|(s, e)| serde_json::json!({"start": s, "end": e}))
                .collect();
            assert_json_eq(
                &Value::Array(ranges),
                &query["ranges"],
                &format!("originalRanges[{name}] {start}..{end}"),
            );
            let range = original_range(&expected_filtered, start, end)
                .map(|(s, e)| serde_json::json!({"start": s, "end": e}))
                .unwrap_or(Value::Null);
            assert_json_eq(&range, &query["range"], &format!("originalRange[{name}]"));
        }
        for query in case["offsetQueries"].as_array().unwrap() {
            let offset = query["originalOffset"].as_u64().unwrap() as usize;
            let actual = filtered_offset_for_original(&expected_filtered, offset)
                .map(Value::from)
                .unwrap_or(Value::Null);
            assert_json_eq(
                &actual,
                &query["filteredOffset"],
                &format!("filteredOffsetForOriginal[{name}] {offset}"),
            );
        }
    }
}

#[test]
fn narration_parity() {
    let data = fixture("narration.json");
    for (idx, case) in data["cases"].as_array().unwrap().iter().enumerate() {
        let chapters: Vec<StoredChapter> = from_value(&case["chapters"]);
        let settings: TextFilterSettings = from_value(&case["settings"]);
        let book_id = "book1";
        let units = build_narration_units(book_id, &chapters, &settings);
        let units_value: Vec<Value> = units.iter().map(to_value).collect();
        assert_json_eq(
            &Value::Array(units_value),
            &case["units"],
            &format!("buildNarrationUnits case {idx}"),
        );
        let _: Vec<NarrationUnit> = from_value(&case["units"]);
    }
    for case in data["sentenceCases"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        let layout: ParagraphLayout = from_value(&case["layout"]);
        let settings: TextFilterSettings = from_value(&case["settings"]);
        let ranges = sentence_ranges_for_paragraph(text, &settings, &layout);
        assert_json_eq(
            &to_value(&ranges),
            &case["ranges"],
            &format!("sentenceRanges {}", case["name"]),
        );
    }
}

#[test]
fn code_detection_parity() {
    let data = fixture("code_detection.json");
    for case in data["lineCases"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        let indented = case["indented"].as_bool().unwrap();
        let expected_score = case["score"].as_f64().unwrap();
        let score = line_score(text, indented);
        assert!(
            (score - expected_score).abs() < 1e-9,
            "lineScore({text:?}) = {score}, expected {expected_score}"
        );
        assert_eq!(
            is_likely_code_line(text, indented),
            case["likely"].as_bool().unwrap(),
            "isLikelyCodeLine({text:?})"
        );
        assert_eq!(
            is_comment_line(text),
            case["comment"].as_bool().unwrap(),
            "isCommentLine({text:?})"
        );
    }
    for case in data["blockCases"].as_array().unwrap() {
        let lines: Vec<CodeLineInfo> = from_value(&case["lines"]);
        assert_eq!(
            is_likely_code_block(&lines),
            case["likely"].as_bool().unwrap(),
            "isLikelyCodeBlock({:?})",
            lines
        );
    }
    for case in data["continueCases"].as_array().unwrap() {
        let prev = case["prev"].as_str().unwrap();
        let next = case["next"].as_str().unwrap();
        let aligned = case["aligned"].as_bool().unwrap();
        assert_eq!(
            code_blocks_continue_across_pages(prev, next, aligned),
            case["continues"].as_bool().unwrap()
        );
    }
    for case in data["inlineCases"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        let runs = find_inline_code_runs(text);
        let runs_value: Vec<Value> = runs
            .iter()
            .map(|r| serde_json::json!({"start": r.start, "end": r.end}))
            .collect();
        assert_json_eq(
            &Value::Array(runs_value),
            &case["runs"],
            &format!("findInlineCodeRuns({text:?})"),
        );
        let units: Vec<u16> = text.encode_utf16().collect();
        let slices: Vec<String> = runs
            .iter()
            .map(|r| String::from_utf16_lossy(&units[r.start..r.end]))
            .collect();
        let expected_slices: Vec<String> = case["slices"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        assert_eq!(slices, expected_slices, "inline slices for {text:?}");
    }
}

#[test]
fn extraction_lines_and_order_parity() {
    let data = fixture("extraction.json");
    for case in data["fragmentCases"].as_array().unwrap() {
        let fragments: Vec<TextFragment> = from_value(&case["fragments"]);
        let page_width = case["pageWidth"].as_f64().unwrap();
        let page_height = case["pageHeight"].as_f64().unwrap();
        let lines = build_lines(&fragments, page_width, page_height);
        assert_json_eq(
            &to_value(&lines),
            &case["lines"],
            &format!("buildLines[{}]", case["name"]),
        );
    }
    for case in data["orderCases"].as_array().unwrap() {
        let lines: Vec<LayoutLine> = from_value(&case["lines"]);
        let page_width = case["pageWidth"].as_f64().unwrap();
        let ordered = order_lines_by_columns(lines, page_width);
        assert_json_eq(
            &to_value(&ordered),
            &case["ordered"],
            &format!("orderLinesByColumns[{}]", case["name"]),
        );
    }
    for case in data["runningHeaderCases"].as_array().unwrap() {
        let mut pages: BTreeMap<i32, Vec<LayoutLine>> = BTreeMap::new();
        for page in case["pages"].as_array().unwrap() {
            pages.insert(
                page["pageNumber"].as_i64().unwrap() as i32,
                from_value(&page["lines"]),
            );
        }
        let mut heights: HashMap<i32, f64> = HashMap::new();
        for item in case["heights"].as_array().unwrap() {
            heights.insert(
                item["pageNumber"].as_i64().unwrap() as i32,
                item["height"].as_f64().unwrap(),
            );
        }
        let page_count = case["pageCount"].as_u64().unwrap() as usize;
        let cleaned = remove_running_headers_footers(&pages, &heights, page_count);
        let cleaned_value: Vec<Value> = cleaned
            .into_iter()
            .map(|(page, lines)| serde_json::json!({"pageNumber": page, "lines": to_value(&lines)}))
            .collect();
        assert_json_eq(
            &Value::Array(cleaned_value),
            &case["cleaned"],
            &format!("removeRunningHeadersFooters[{}]", case["name"]),
        );
    }
    for case in data["statsCases"].as_array().unwrap() {
        let mut pages: BTreeMap<i32, Vec<LayoutLine>> = BTreeMap::new();
        for page in case["pages"].as_array().unwrap() {
            pages.insert(
                page["pageNumber"].as_i64().unwrap() as i32,
                from_value(&page["lines"]),
            );
        }
        let stats = compute_layout_stats(&pages);
        assert_json_eq(&to_value(&stats), &case["expected"], "computeLayoutStats");
    }
}

#[test]
fn extraction_layout_and_classification_parity() {
    let data = fixture("extraction.json");
    for case in data["layoutPageCases"].as_array().unwrap() {
        let lines: Vec<LayoutLine> = from_value(&case["lines"]);
        let stats: PageLayoutStats = from_value(&case["stats"]);
        let blocks = layout_page_blocks(
            &lines,
            case["pageNumber"].as_i64().unwrap() as i32,
            case["pageWidth"].as_f64().unwrap(),
            case["pageHeight"].as_f64().unwrap(),
            stats,
        );
        assert_json_eq(
            &to_value(&blocks),
            &case["blocks"],
            &format!("layoutPageBlocks[{}]", case["name"]),
        );
    }
    for case in data["classifyCases"].as_array().unwrap() {
        let blocks: Vec<ExtractedBlock> = from_value(&case["blocks"]);
        let page_count = case["pageCount"].as_u64().unwrap() as usize;
        let categories = classify_structural(&blocks, page_count);
        assert_json_eq(
            &to_value(&categories),
            &case["categories"],
            &format!("classifyStructural[{}]", case["name"]),
        );
    }
    for case in data["structureCases"].as_array().unwrap() {
        let blocks: Vec<ExtractedBlock> = from_value(&case["blocks"]);
        let outline: Vec<OutlineItem> = from_value(&case["outline"]);
        let book_id = case["documentId"].as_str().unwrap();
        let structure = build_structure(&blocks, &outline, book_id);
        assert_json_eq(
            &to_value(&structure),
            &case["expected"],
            &format!("buildStructure[{}]", case["name"]),
        );
    }
    for case in data["outlineTreeCases"].as_array().unwrap() {
        let tree: Vec<OutlineNode> = from_value(&case["tree"]);
        let pages: HashMap<String, i32> = from_value(&case["pages"]);
        let flat = flatten_outline_tree(&tree, &pages);
        assert_json_eq(&to_value(&flat), &case["expected"], "flattenOutlineTree");
    }
    for case in data["descriptionCases"].as_array().unwrap() {
        let blocks: Vec<ExtractedBlock> = from_value(&case["blocks"]);
        let fallback = case["fallback"].as_str().unwrap();
        assert_eq!(
            build_description(&blocks, fallback),
            case["description"].as_str().unwrap(),
            "buildDescription[{}]",
            case["name"]
        );
    }
    let misc = &data["miscCases"];
    for case in misc["normalizeRunning"].as_array().unwrap() {
        assert_eq!(
            normalize_running_text(case["input"].as_str().unwrap()),
            case["output"].as_str().unwrap()
        );
    }
    for case in misc["fontSize"].as_array().unwrap() {
        let actual = estimated_font_size(
            case["text"].as_str().unwrap(),
            case["height"].as_f64().unwrap(),
            case["fontSize"].as_f64().unwrap(),
        );
        let expected = case["expected"].as_f64().unwrap();
        assert!(
            (actual - expected).abs() < 1e-12,
            "estimatedFontSize {case}"
        );
    }
    for case in misc["captions"].as_array().unwrap() {
        assert_eq!(
            is_caption_text(case["text"].as_str().unwrap()),
            case["caption"].as_bool().unwrap()
        );
    }
}

#[test]
fn pagination_parity() {
    let data = fixture("chunking.json");
    for case in data["paginationCases"].as_array().unwrap() {
        let cfg = &case["config"];
        let font_size = cfg["fontSize"].as_f64().unwrap();
        let line_height = cfg["lineHeight"].as_f64().unwrap();
        let measure = cfg["measure"].as_f64().unwrap();
        let lines_per_page = compute_lines_per_page(font_size, line_height);
        assert_eq!(
            lines_per_page,
            case["linesPerPage"].as_u64().unwrap() as usize
        );
        let entries: Vec<PaginationEntry> = from_value(&case["entries"]);
        let settings = ReaderPaginationSettings {
            font_size,
            line_height,
            measure,
        };
        for (idx, entry) in entries.iter().enumerate() {
            let actual = estimate_entry_lines(entry, &settings);
            let expected = case["estimate"][idx].as_f64().unwrap();
            assert!(
                (actual - expected).abs() < 1e-9,
                "estimateEntryLines[{}] = {actual}, expected {expected}",
                entry.id
            );
        }
        let pages = paginate_entries(&entries, &settings, lines_per_page);
        assert_json_eq(&to_value(&pages), &case["pages"], "paginateEntries");
    }
}

#[test]
fn hash_parity() {
    let data = fixture("hash.json");
    for case in data["hashCases"].as_array().unwrap() {
        let input = case["input"].as_str().unwrap();
        assert_eq!(
            fnv1a32(input),
            case["fnv1a32"].as_u64().unwrap() as u32,
            "fnv1a32({input:?})"
        );
        assert_eq!(
            sha256_hex(input.as_bytes()),
            case["sha256"].as_str().unwrap(),
            "sha256({input:?})"
        );
    }
    for case in data["ttsKeyCases"].as_array().unwrap() {
        let provider = case["providerId"].as_str().unwrap();
        let model = case["modelId"].as_str().unwrap();
        let voice = case["voiceId"].as_str();
        let text = case["text"].as_str().unwrap();
        assert_eq!(
            tts_cache_key(provider, model, voice, text),
            case["key"].as_str().unwrap(),
            "ttsCacheKey"
        );
    }
    for case in data["contentHashes"].as_array().unwrap() {
        let bytes = case["bytesUtf8"].as_str().unwrap().as_bytes();
        assert_eq!(sha256_hex(bytes), case["sha256"].as_str().unwrap());
        assert_eq!(
            fnv_content_hash(bytes),
            case["fnvFallback"].as_str().unwrap()
        );
    }
}
