//! Edge-case coverage across all modules: empty inputs, Unicode/CJK/RTL,
//! UTF-16 surrogate lengths, malformed inputs, and Dart-only logic that has no
//! TypeScript fixture generator (sync diff, export rendering, backup schema).

use std::collections::{BTreeMap, HashMap};

use goosh_core::chunking::{
    build_narration_units, build_tts_segments, filtered_offset_for_original_offset,
    paginate_entries, sentence_bounds_at, sentence_spans, split_speech_utterances,
    split_text_offsets, trim_tts_segment_to_filtered_offset, trim_tts_segment_to_offset,
    PaginationEntry, ReaderPaginationSettings,
};
use goosh_core::code_detection::{
    code_blocks_continue_across_pages, find_inline_code_runs, is_comment_line,
    is_likely_code_block, line_score, CodeLineInfo,
};
use goosh_core::export::{
    build_annotation_html, build_annotation_json, build_annotation_markdown,
    build_annotation_plain_text, build_backup_json, escape_html_text, escape_markdown_body,
    escape_markdown_inline, export_file_base_name, parse_backup_json, AnnotationExportData,
    AnnotationExportOptions, BackupData, ExportBookmark, ExportHighlight, ExportImageHighlight,
    ExportNote, ExportPosition,
};
use goosh_core::extraction::{
    build_description, build_lines, build_structure, classify_structural, estimated_font_size,
    flatten_outline_tree, is_caption_text, layout_page_blocks, normalize_running_text,
    order_lines_by_columns, remove_running_headers_footers, ExtractedBlock, LayoutLine,
    OutlineItem, OutlineNode, PageLayoutStats,
};
use goosh_core::hash::{fnv1a32, fnv_content_hash, sha256_hex, tts_cache_key};
use goosh_core::search::{
    compare_position_keys, compare_positions, latest_position, normalize_for_search,
    normalize_search_with_map, parse_position_key, position_key, search_book_sorted,
    search_normalized, search_normalized_with_snippets, search_paragraphs, search_snippet,
    PositionKind, ReadingPosition,
};
use goosh_core::sync::{
    apply_push_stage, apply_sync_pull, build_push_batch, clear_pushed_dirty, compute_change_set,
    diff_book_metadata, merge_local_reader_settings, strip_local_only_reader_settings,
    BookApplyOutcome, ChangeAction, LocalBook, LocalBookmark, LocalHighlight, LocalSettings,
    LocalSyncState, RemoteBook, RemoteBookmark, RemoteHighlight, RemoteReadingPosition,
    RemoteSettings, RemoteSyncPull, SyncPushBatch,
};
use goosh_core::text_filter::{
    decode_text_filter, filter_paragraph_text, filter_paragraph_text_only,
    filtered_offset_for_original, normalize_text_filter, original_offset_for_filtered,
    original_range, original_ranges, summarize_text_filter,
};
use goosh_core::types::{
    LayoutRunFlag, LayoutSpan, Paragraph, ParagraphKind, ParagraphLayout, StoredChapter,
    TextFilterSettings,
};
use serde_json::json;

fn frag(
    text: &str,
    left: f64,
    top: f64,
    width: f64,
    font_size: f64,
) -> goosh_core::extraction::TextFragment {
    goosh_core::extraction::TextFragment {
        text: text.into(),
        left,
        top,
        right: left + width,
        bottom: top + font_size,
        font_size,
        ..Default::default()
    }
}

fn line(text: &str, left: f64, top: f64, width: f64, font_size: f64) -> LayoutLine {
    LayoutLine {
        text: text.into(),
        left,
        right: left + width,
        top,
        bottom: top + font_size,
        height: font_size,
        font_size,
        ..Default::default()
    }
}

#[test]
fn text_filter_unicode_rtl_and_malformed_layouts() {
    let settings = TextFilterSettings {
        skip_round_brackets: true,
        skip_square_brackets: true,
        skip_urls: true,
        ..Default::default()
    };
    let rtl = "مرحبا (skip) بالعالم [حذف] نهاية.";
    let out = filter_paragraph_text(rtl, &ParagraphLayout::default(), &settings);
    assert_eq!(out.text, "مرحبا بالعالم نهاية.");

    let cjk = "日本語（保持） (remove) 中文 [remove] 終わり。";
    let out = filter_paragraph_text(cjk, &ParagraphLayout::default(), &settings);
    assert_eq!(out.text, "日本語（保持） 中文 終わり。");

    // Malformed negative / out-of-range geometry is clamped safely.
    let layout = ParagraphLayout {
        super_sub_runs: Some(vec![
            LayoutRunFlag {
                start: 0,
                end: 1000,
                kind: 1,
            },
            LayoutRunFlag {
                start: 50,
                end: 60,
                kind: -1,
            },
        ]),
        spans: vec![LayoutSpan {
            start: 100,
            end: 2,
            left: 0.0,
            top: 0.0,
            right: 0.1,
            bottom: 0.1,
        }],
        bounds: Some([0.1, 0.1, 0.9, 0.9]),
        ..Default::default()
    };
    let sup = TextFilterSettings {
        skip_superscripts_subscripts: true,
        margin_left: 20.0,
        ..Default::default()
    };
    let out = filter_paragraph_text("Hello 😀 world", &layout, &sup);
    // Whole paragraph is excluded by the out-of-bounds span center after the
    // superscript run is clamped; must not panic or slice surrogates.
    assert!(out.text.is_empty());
    assert!(out.runs.is_empty());

    let only = filter_paragraph_text("😀😀", &ParagraphLayout::default(), &settings);
    assert_eq!(only.text, "😀😀");
    assert_eq!(only.runs[0].original_end, 4);
    assert_eq!(original_offset_for_filtered(&only, 4), Some(4));
    assert_eq!(filtered_offset_for_original(&only, 2), Some(2));

    let empty = filter_paragraph_text_only("", &ParagraphLayout::default(), &settings);
    assert_eq!(empty, "");
}

#[test]
fn text_filter_decode_and_summary_edge_cases() {
    assert_eq!(
        decode_text_filter(&json!(null)),
        TextFilterSettings::default()
    );
    let decoded = decode_text_filter(&json!({
        "marginTop": "nope",
        "marginBottom": 1e9,
        "skipCurlyBrackets": true,
        "skipUrls": 1
    }));
    assert_eq!(decoded.margin_top, 0.0);
    assert_eq!(decoded.margin_bottom, 45.0);
    assert!(decoded.skip_curly_brackets);
    assert!(!decoded.skip_urls);
    let mut s = TextFilterSettings {
        margin_top: f64::NAN,
        margin_left: f64::INFINITY,
        margin_right: -5.0,
        skip_vertical_text: true,
        ..Default::default()
    };
    normalize_text_filter(&mut s);
    assert_eq!(s.margin_top, 0.0);
    assert_eq!(s.margin_left, 0.0);
    assert_eq!(s.margin_right, 0.0);
    assert!(summarize_text_filter(&s).has_skip_text_filters);
    assert!(!summarize_text_filter(&s).is_default);
    // Whitespace-only / bracket-only paragraphs produce empty runs.
    let cleaned = filter_paragraph_text(
        " (only) ",
        &ParagraphLayout::default(),
        &TextFilterSettings {
            skip_round_brackets: true,
            ..Default::default()
        },
    );
    assert_eq!(cleaned.text, "");
    assert!(original_ranges(&cleaned, 0, 5).is_empty());
    assert!(original_range(&cleaned, 0, 5).is_none());
    assert!(filtered_offset_for_original(&cleaned, 0).is_none());
}

#[test]
fn code_detection_unicode_and_inline_offsets() {
    assert_eq!(line_score("", false), 0.0);
    assert!(!is_comment_line(""));
    assert!(!is_likely_code_block(&[]));
    // CJK/RTL prose stays calm.
    assert!(!is_likely_code_block(&[CodeLineInfo::new(
        "日本語の説明です。"
    )]));
    assert!(!is_likely_code_block(&[CodeLineInfo::new("مرحبا بالعالم")]));
    assert!(!code_blocks_continue_across_pages("", "", true));
    assert!(!code_blocks_continue_across_pages("a", "b", false));

    let text = "😀 `code` and os.path.join(a, b) plus src/main.ts";
    let runs = find_inline_code_runs(text);
    let units: Vec<u16> = text.encode_utf16().collect();
    let slices: Vec<String> = runs
        .iter()
        .map(|r| String::from_utf16_lossy(&units[r.start..r.end]))
        .collect();
    assert!(slices.iter().any(|s| s == "code"));
    assert!(slices.iter().any(|s| s.starts_with("os.path.join")));
    assert!(slices.iter().any(|s| s == "src/main.ts"));
    for run in &runs {
        assert!(run.start < run.end);
        assert!(run.end <= units.len());
        // Offsets never split a surrogate pair.
        if run.start < units.len() && run.start > 0 {
            assert!(!(0xD800..=0xDBFF).contains(&units[run.start - 1]));
        }
    }
}

#[test]
fn sentence_and_chunking_edges() {
    assert!(split_text_offsets("   \n\t ", 1200).is_empty());
    assert_eq!(
        split_text_offsets("short", 1200),
        vec![goosh_core::chunking::TextRange { start: 0, end: 5 }]
    );
    let long_word = "a".repeat(50);
    let ranges = split_text_offsets(&long_word, 20);
    assert_eq!(ranges.len(), 3);
    assert_eq!(
        ranges[0],
        goosh_core::chunking::TextRange { start: 0, end: 20 }
    );
    let text = "First sentence. Second sentence is longer than the limit here.";
    let ranges = split_text_offsets(text, 25);
    let pieces: Vec<&str> = ranges.iter().map(|r| &text[r.start..r.end]).collect();
    assert_eq!(pieces[0], "First sentence.");

    assert!(split_speech_utterances("  ", 180).is_empty());
    assert_eq!(split_speech_utterances("short text", 180).len(), 1);
    let long = "One sentence. ".repeat(40);
    let ranges = split_speech_utterances(&long, 180);
    assert!(ranges.len() > 1);
    for r in &ranges {
        assert!(r.end - r.start <= 180);
        assert!(r.end > r.start);
    }

    assert!(sentence_spans("   ").is_empty());
    assert_eq!(
        sentence_bounds_at("", 0),
        goosh_core::chunking::TextRange { start: 0, end: 0 }
    );
    let spans = sentence_spans("Hello. \"Quoted!\" Next… done");
    assert_eq!(spans.len(), 4);
    assert_eq!(
        spans[0],
        goosh_core::chunking::TextRange { start: 0, end: 6 }
    );
    assert_eq!(
        spans[1],
        goosh_core::chunking::TextRange { start: 7, end: 16 }
    );
    assert_eq!(
        spans[3],
        goosh_core::chunking::TextRange { start: 23, end: 27 }
    );
    let bounds = sentence_bounds_at("One. Two. Three.", 6);
    assert_eq!(bounds, goosh_core::chunking::TextRange { start: 5, end: 9 });
    assert_eq!(
        sentence_bounds_at("...", 1),
        goosh_core::chunking::TextRange { start: 0, end: 2 }
    );
}

#[test]
fn narration_and_tts_segments_with_filters() {
    let settings = TextFilterSettings {
        skip_round_brackets: true,
        skip_urls: true,
        ..Default::default()
    };
    let chapter = StoredChapter {
        id: "c1".into(),
        document_id: "b1".into(),
        title: "One".into(),
        order_index: 0,
        start_page: 1,
        paragraphs: vec![Paragraph {
            id: "p1".into(),
            document_id: "b1".into(),
            chapter_id: "c1".into(),
            order_index: 0,
            kind: ParagraphKind::Body,
            text: "Alpha (skip) one. Beta https://example.com/x two.".into(),
            source_page: 1,
            layout: None,
        }],
    };
    let units = build_narration_units("b1", std::slice::from_ref(&chapter), &settings);
    assert_eq!(units.len(), 2);
    assert_eq!(units[0].speak_text, "Alpha one.");
    for unit in &units {
        assert!(unit.original_end <= chapter.paragraphs[0].text.encode_utf16().count());
        assert!(unit.original_start < unit.original_end);
    }

    let mut titles = HashMap::new();
    titles.insert("c1".to_string(), "One".to_string());
    let segments = build_tts_segments(&chapter.paragraphs, &titles, &HashMap::new(), &settings);
    assert!(!segments.is_empty());
    assert!(segments[0].text.contains("Alpha one."));
    assert!(!segments[0].offset_spans.is_empty());
    let seg = &segments[0];
    assert_eq!(
        filtered_offset_for_original_offset(seg, seg.start_offset),
        Some(0)
    );
    let trimmed = trim_tts_segment_to_filtered_offset(seg, 6);
    assert!(trimmed.text.starts_with("one"));
    if let Some(offset_trimmed) = trim_tts_segment_to_offset(seg, seg.start_offset + 1) {
        assert!(offset_trimmed.text.len() <= seg.text.len());
    }
    // Empty text yields no segments but trims stay safe.
    let empty_seg = goosh_core::chunking::TtsSegment {
        id: "p:0-0".into(),
        paragraph_id: "p".into(),
        chapter_id: "c".into(),
        chapter_title: String::new(),
        source_page: 1,
        start_offset: 0,
        end_offset: 0,
        text: String::new(),
        offset_spans: Vec::new(),
    };
    assert_eq!(
        trim_tts_segment_to_filtered_offset(&empty_seg, 0),
        empty_seg
    );
    assert!(trim_tts_segment_to_offset(&empty_seg, 3).is_none());
}

#[test]
fn pagination_edges() {
    let settings = ReaderPaginationSettings::default();
    assert_eq!(
        paginate_entries(&[], &settings, 30),
        vec![Vec::<usize>::new()]
    );
    let entries = vec![
        PaginationEntry {
            id: "f".into(),
            is_figure: true,
            kind: ParagraphKind::Body,
            text: String::new(),
        },
        PaginationEntry {
            id: "c".into(),
            is_figure: false,
            kind: ParagraphKind::Code,
            text: "a\nb\nc".into(),
        },
    ];
    let pages = paginate_entries(&entries, &settings, 10);
    assert_eq!(pages, vec![vec![0], vec![1]]);
    assert_eq!(goosh_core::chunking::compute_lines_per_page(19.0, 1.65), 30);
}

#[test]
fn extraction_edges_and_structural_helpers() {
    assert!(build_lines(&[], 600.0, 800.0).is_empty());
    let lines = build_lines(&[frag("   ", 0.0, 0.0, 5.0, 10.0)], 600.0, 800.0);
    assert!(lines.is_empty());
    assert!(order_lines_by_columns(Vec::new(), 600.0).is_empty());
    assert!(layout_page_blocks(&[], 1, 600.0, 800.0, PageLayoutStats::default()).is_empty());
    assert!(classify_structural(&[], 0).is_empty());

    // Fewer than five pages: repeated headers are kept, page numbers removed.
    let mut pages = BTreeMap::new();
    let mut heights = HashMap::new();
    for p in 1..=3 {
        pages.insert(
            p,
            vec![
                line("Chapter Heading", 40.0, 10.0, 150.0, 9.0),
                line(&format!("Body text {p}"), 40.0, 200.0, 400.0, 10.0),
                line(&p.to_string(), 290.0, 770.0, 12.0, 8.0),
            ],
        );
        heights.insert(p, 800.0);
    }
    let cleaned = remove_running_headers_footers(&pages, &heights, 3);
    assert!(cleaned[&1].iter().any(|l| l.text == "Chapter Heading"));
    assert!(cleaned[&1].iter().all(|l| l.text != "1"));
    assert_eq!(normalize_running_text("Page 12 Of 34"), "page # of #");
    assert!(is_caption_text("Figure 1: Map"));
    assert!(!is_caption_text("Figures are fun"));
    assert_eq!(estimated_font_size("abc", 0.0, 0.0), 0.0);
    assert!(estimated_font_size("abc", 10.0, 0.0) > estimated_font_size("a,b", 10.0, 0.0));

    // Empty structure fallback.
    let empty = build_structure(&[], &[], "b");
    assert_eq!(empty.chapters.len(), 1);
    assert_eq!(empty.chapters[0].title, "Document");
    assert_eq!(empty.toc[0].target_paragraph_id, "");

    // Outline promotion when depth 0 is too sparse: depth 1 becomes chapter level.
    let blocks = vec![
        ExtractedBlock {
            kind: ParagraphKind::Body,
            text: "Preface".into(),
            source_page: 1,
            layout: ParagraphLayout::default(),
            font_size: 10.0,
            line_count: 1,
            bounds: [0.1, 0.1, 0.9, 0.2],
            ..Default::default()
        },
        ExtractedBlock {
            kind: ParagraphKind::Heading,
            text: "Chapter A".into(),
            source_page: 2,
            layout: ParagraphLayout::default(),
            font_size: 10.0,
            line_count: 1,
            bounds: [0.1, 0.1, 0.9, 0.2],
            ..Default::default()
        },
        ExtractedBlock {
            kind: ParagraphKind::Heading,
            text: "Chapter B".into(),
            source_page: 3,
            layout: ParagraphLayout::default(),
            font_size: 10.0,
            line_count: 1,
            bounds: [0.1, 0.1, 0.9, 0.2],
            ..Default::default()
        },
    ];
    let outline = vec![
        OutlineItem {
            title: "Part".into(),
            depth: 0,
            page: 1,
        },
        OutlineItem {
            title: "Chapter A".into(),
            depth: 1,
            page: 2,
        },
        OutlineItem {
            title: "Chapter B".into(),
            depth: 1,
            page: 3,
        },
    ];
    let structure = build_structure(&blocks, &outline, "b");
    let titles: Vec<&str> = structure
        .chapters
        .iter()
        .map(|c| c.title.as_str())
        .collect();
    assert_eq!(titles, vec!["Front matter", "Chapter A", "Chapter B"]);
    assert_eq!(structure.toc[0].depth, 0);
    assert_eq!(structure.toc[1].depth, 0);
    assert_eq!(structure.toc[2].depth, 0);

    let tree = vec![OutlineNode {
        title: "Root".into(),
        dest: Some("p1".into()),
        items: vec![OutlineNode {
            title: "Child".into(),
            dest: Some("missing".into()),
            items: Vec::new(),
        }],
    }];
    let mut pages_map = HashMap::new();
    pages_map.insert("p1".to_string(), 1);
    let flat = flatten_outline_tree(&tree, &pages_map);
    assert_eq!(flat.len(), 1);
    assert_eq!(flat[0].title, "Root");

    assert_eq!(build_description(&[], "Fallback"), "Fallback");
    let long = vec![ExtractedBlock {
        kind: ParagraphKind::Body,
        text: "word ".repeat(100),
        layout: ParagraphLayout::default(),
        ..Default::default()
    }];
    let desc = build_description(&long, "Fallback");
    assert!(desc.ends_with('…'));
    assert_eq!(desc.encode_utf16().count(), 318);
}

#[test]
fn search_and_position_edges() {
    let paragraphs = vec![
        Paragraph {
            id: "p0".into(),
            chapter_id: "c1".into(),
            kind: ParagraphKind::PagePlaceholder,
            text: "target".into(),
            ..Default::default()
        },
        Paragraph {
            id: "p1".into(),
            chapter_id: "c1".into(),
            order_index: 1,
            text: "aaaa target TARGET".into(),
            ..Default::default()
        },
    ];
    let mut titles = HashMap::new();
    titles.insert("c1".to_string(), "One".to_string());
    let result = search_paragraphs(&paragraphs, "target", &titles, 1);
    assert_eq!(result.total_count, 2);
    assert_eq!(result.matches.len(), 1);
    assert!(result.truncated);
    let result = search_paragraphs(&paragraphs, "  ", &titles, 10);
    assert_eq!(result.total_count, 0);
    let result = search_paragraphs(&paragraphs, "target", &titles, 0);
    assert_eq!(result.total_count, 0);
    let overlapped = search_paragraphs(
        &[Paragraph {
            id: "x".into(),
            text: "aaaa".into(),
            ..Default::default()
        }],
        "aa",
        &HashMap::new(),
        10,
    );
    assert_eq!(overlapped.total_count, 2);
    let sorted = search_book_sorted(&paragraphs, "target", &titles, 10);
    assert_eq!(sorted.total_count, 2);

    assert_eq!(search_snippet("short", 0, 5), "short");
    assert_eq!(search_snippet_with_empty("", 0, 0), "");

    let normalized = normalize_search_with_map("  Café\tNAÏVE  ");
    assert_eq!(normalized.text, "cafe naive");
    assert_eq!(normalize_for_search("東京"), "東京");
    assert_eq!(search_normalized("Straße", "strasse").len(), 0); // simple lowercase fold
    let matches = search_normalized_with_snippets("A café here", "cafe");
    assert_eq!(matches.len(), 1);
    assert!(matches[0].2.contains("café"));
    assert!(search_normalized("anything", "   ").is_empty());

    assert_eq!(position_key("b", PositionKind::Reading), "b:reading");
    assert!(parse_position_key("no-kind").is_none());
    assert_eq!(
        compare_position_keys(
            &("a".into(), PositionKind::Reading),
            &("b".into(), PositionKind::Reading)
        ),
        std::cmp::Ordering::Less
    );
    let a = ReadingPosition {
        document_id: "b".into(),
        kind: Some(PositionKind::Reading),
        percent: 0.2,
        page_index: 1,
        chapter_id: "c".into(),
        paragraph_id: "p".into(),
        ..Default::default()
    };
    let b = ReadingPosition {
        percent: 0.8,
        ..a.clone()
    };
    assert_eq!(compare_positions(&a, &b), std::cmp::Ordering::Less);
    assert_eq!(latest_position(&a, &b).percent, 0.8);
    let nan = ReadingPosition {
        percent: f64::NAN,
        ..a.clone()
    };
    assert!(compare_positions(&nan, &b) != std::cmp::Ordering::Less);
}

fn search_snippet_with_empty(text: &str, start: usize, end: usize) -> String {
    search_snippet(text, start, end)
}

#[test]
fn sync_edges_and_change_sets() {
    let mut state = LocalSyncState::default();
    state.books.insert(
        "b1".into(),
        LocalBook {
            id: "b1".into(),
            title: "Local".into(),
            author: "A".into(),
            page_count: 2,
            source_file_name: "a.pdf".into(),
            added_at: "2024-01-01T00:00:00.000Z".into(),
            dirty: false,
            ..Default::default()
        },
    );
    state.bookmarks.insert(
        "bm1".into(),
        LocalBookmark {
            id: "bm1".into(),
            book_id: "b1".into(),
            chapter_id: "c".into(),
            paragraph_id: "p".into(),
            char_offset: 2,
            created_at: "2024-01-01T00:00:00.000Z".into(),
            updated_at: String::new(),
            deleted_at: None,
            dirty: true,
        },
    );
    state.settings = LocalSettings {
        reader_json: r#"{"fontSize":18,"pageLayout":"twoPage"}"#.into(),
        tts_json: "{}".into(),
        updated_at: String::new(),
        dirty: false,
    };

    let remote = RemoteSyncPull {
        books: vec![RemoteBook {
            id: "b1".into(),
            title: "Remote".into(),
            author: "A".into(),
            page_count: 2,
            source_file_name: "a.pdf".into(),
            added_at: "2024-01-01T00:00:00.000Z".into(),
            ..Default::default()
        }],
        reading_positions: vec![RemoteReadingPosition {
            book_id: "b1".into(),
            chapter_id: "c".into(),
            paragraph_id: "p".into(),
            char_offset: 1,
            percent: -0.5,
            finished: false,
            updated_at: None,
        }],
        highlights: vec![RemoteHighlight {
            id: "h1".into(),
            book_id: "b1".into(),
            chapter_id: "c".into(),
            paragraph_id: "p".into(),
            start_offset: 0,
            end_offset: 1,
            color: "amber".into(),
            created_at: "2024-01-01T00:00:00.000Z".into(),
            deleted_at: Some("2024-02-01T00:00:00.000Z".into()),
            updated_at: None,
        }],
        bookmarks: vec![
            RemoteBookmark {
                id: "bm1".into(),
                book_id: "b1".into(),
                chapter_id: "c".into(),
                paragraph_id: "other".into(),
                char_offset: 9,
                created_at: "2024-01-01T00:00:00.000Z".into(),
                deleted_at: None,
                updated_at: None,
            },
            RemoteBookmark {
                id: "bm2".into(),
                book_id: "b1".into(),
                chapter_id: "c".into(),
                paragraph_id: "p".into(),
                char_offset: 0,
                created_at: "2024-01-01T00:00:00.000Z".into(),
                deleted_at: None,
                updated_at: None,
            },
        ],
        settings: Some(RemoteSettings {
            reader_json: "{\"fontSize\":20,\"orientation\":\"vertical\",\"theme\":\"night\"}"
                .into(),
            tts_json: "{\"rate\":1.5}".into(),
            updated_at: None,
        }),
    };
    let result = apply_sync_pull(&mut state, &remote, "now");
    assert_eq!(result.conflicts, 1); // dirty local bookmark wins
    assert_eq!(result.pulled_books, 1);
    assert_eq!(state.books["b1"].title, "Remote");
    assert!(!state.books["b1"].dirty);
    assert_eq!(state.reading_positions["b1"].percent, 0.0);
    assert_eq!(
        state.highlights["h1"].deleted_at.as_deref(),
        Some("2024-02-01T00:00:00.000Z")
    );
    assert_eq!(state.bookmarks["bm1"].paragraph_id, "p"); // dirty local kept
    assert_eq!(state.bookmarks["bm2"].char_offset, 0);
    let merged: serde_json::Value = serde_json::from_str(&state.settings.reader_json).unwrap();
    assert_eq!(merged["fontSize"], 20);
    assert_eq!(merged["pageLayout"], "twoPage");
    assert_eq!(merged["ttsJson"], serde_json::Value::Null);
    assert_eq!(state.settings.tts_json, "{\"rate\":1.5}");

    // Dirty settings win.
    state.settings.dirty = true;
    let result = apply_sync_pull(&mut state, &remote, "later");
    assert!(result.conflicts >= 1);
    assert_eq!(state.settings.updated_at, "now");

    // Dirty book survives remote tombstone; clean book gets purged.
    let mut state2 = LocalSyncState::default();
    state2.books.insert(
        "b1".into(),
        LocalBook {
            id: "b1".into(),
            dirty: true,
            ..Default::default()
        },
    );
    let outcome = apply_remote_book_for_test(&state2, "b1", true);
    assert!(matches!(outcome, BookApplyOutcome::SkippedDirty));
    assert!(
        apply_sync_pull(
            &mut state2,
            &RemoteSyncPull {
                books: vec![RemoteBook {
                    id: "b1".into(),
                    deleted_at: Some("x".into()),
                    ..Default::default()
                }],
                ..Default::default()
            },
            "now"
        )
        .conflicts
            == 1
    );

    // Push stage clears only pushed rows.
    let mut state3 = LocalSyncState::default();
    let mut book = LocalBook {
        id: "b1".into(),
        title: "T".into(),
        dirty: true,
        cover_path: Some("/c".into()),
        ..Default::default()
    };
    state3.books.insert("b1".into(), book.clone());
    book.id = "b2".into();
    book.cover_path = None;
    book.dirty = false;
    state3.books.insert("b2".into(), book);
    let batch = apply_push_stage(&mut state3);
    assert_eq!(batch.books.len(), 1);
    assert_eq!(batch.cover_upload_book_ids, vec!["b1"]);
    assert!(!state3.books["b1"].dirty);
    // Applying an identical batch again is safe.
    clear_pushed_dirty(&mut state3, &SyncPushBatch::default());

    let remote_book = RemoteBook {
        id: "b1".into(),
        title: "T".into(),
        author: String::new(),
        page_count: 0,
        source_file_name: String::new(),
        added_at: String::new(),
        ..Default::default()
    };
    let diff = diff_book_metadata(
        &LocalBook {
            id: "b1".into(),
            title: "Other".into(),
            ..Default::default()
        },
        &remote_book,
    );
    assert!(diff.any_changed());
    assert!(diff.title && !diff.author);
    let _ = build_push_batch(&state3);
    let changes = compute_change_set(&LocalSyncState::default(), &RemoteSyncPull::default());
    assert!(changes.books.is_empty());
    assert_eq!(changes.settings, None);

    assert_eq!(strip_local_only_reader_settings(""), "");
    assert_eq!(merge_local_reader_settings("bad", "bad"), "bad");
    assert_eq!(
        merge_local_reader_settings("bad", "{\"pageLayout\":\"x\"}"),
        "bad"
    );
}

fn apply_remote_book_for_test(state: &LocalSyncState, id: &str, deleted: bool) -> BookApplyOutcome {
    goosh_core::sync::apply_remote_book(
        state.books.get(id),
        &RemoteBook {
            id: id.into(),
            deleted_at: if deleted { Some("x".into()) } else { None },
            ..Default::default()
        },
    )
}

#[test]
fn sync_change_set_metadata_and_actions() {
    let mut local = LocalSyncState::default();
    local.books.insert(
        "b1".into(),
        LocalBook {
            id: "b1".into(),
            title: "New title".into(),
            author: "A".into(),
            page_count: 2,
            source_file_name: "a.pdf".into(),
            added_at: "2024-01-01T00:00:00.000Z".into(),
            dirty: false,
            ..Default::default()
        },
    );
    local.highlights.insert(
        "h1".into(),
        LocalHighlight {
            id: "h1".into(),
            book_id: "b1".into(),
            chapter_id: "c".into(),
            paragraph_id: "p".into(),
            start_offset: 0,
            end_offset: 2,
            color: "amber".into(),
            created_at: "t".into(),
            updated_at: "t".into(),
            deleted_at: None,
            dirty: false,
        },
    );
    local.settings.reader_json = "{\"fontSize\":18}".into();
    let remote = RemoteSyncPull {
        books: vec![RemoteBook {
            id: "b1".into(),
            title: "Old title".into(),
            author: "A".into(),
            page_count: 2,
            source_file_name: "a.pdf".into(),
            added_at: "2024-01-01T00:00:00.000Z".into(),
            ..Default::default()
        }],
        highlights: vec![RemoteHighlight {
            id: "h1".into(),
            book_id: "b1".into(),
            chapter_id: "c".into(),
            paragraph_id: "p".into(),
            start_offset: 0,
            end_offset: 2,
            color: "rose".into(),
            created_at: "t".into(),
            deleted_at: None,
            updated_at: None,
        }],
        settings: Some(RemoteSettings {
            reader_json: "{\"fontSize\":20}".into(),
            tts_json: "{}".into(),
            updated_at: None,
        }),
        ..Default::default()
    };
    let changes = compute_change_set(&local, &remote);
    assert_eq!(changes.books[0].action, ChangeAction::Pull);
    assert!(changes.books[0].metadata_changed);
    assert_eq!(changes.highlights[0].action, ChangeAction::Pull);
    assert_eq!(changes.settings, Some(ChangeAction::Pull));
    local.highlights.get_mut("h1").unwrap().dirty = true;
    let changes = compute_change_set(&local, &remote);
    assert_eq!(changes.highlights[0].action, ChangeAction::Push);
}

#[test]
fn hash_known_vectors() {
    assert_eq!(
        sha256_hex(b""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(fnv1a32(""), 0x811c9dc5);
    assert_eq!(fnv_content_hash(b""), "fnv-811c9dc5");
    assert_eq!(tts_cache_key("p", "m", None, "").len(), 64);
    assert_ne!(
        tts_cache_key("p", "m", Some("v1"), "text"),
        tts_cache_key("p", "m", Some("v2"), "text")
    );
}

#[test]
fn export_rendering_edges_and_options() {
    assert_eq!(escape_markdown_inline("a\\b", false), "a\\\\b");
    assert_eq!(
        escape_markdown_body("1) item\r\n+ plus\rnext"),
        "\\1) item\n\\+ plus\nnext"
    );
    assert_eq!(export_file_base_name("   "), "goosh-annotations");
    assert_eq!(export_file_base_name("Café & Tea 2"), "caf-tea-2");

    let data = AnnotationExportData {
        book_title: "Book <1> *x*".into(),
        book_author: "  ".into(),
        exported_at: "2024-05-01T12:00:00.000Z".into(),
        highlights: vec![ExportHighlight {
            id: "h1".into(),
            chapter_title: "".into(),
            paragraph_id: "p1".into(),
            start_offset: 0,
            end_offset: 4,
            text: "a_b <tag>".into(),
            created_at: "2024-05-01T12:00:00.000Z".into(),
        }],
        notes: vec![ExportNote {
            id: "n1".into(),
            chapter_title: "Ch".into(),
            paragraph_id: "p1".into(),
            start_offset: 0,
            end_offset: 1,
            context: "  ctx  ".into(),
            text: "- note\nline two".into(),
            created_at: "2024-05-01T12:00:00.000Z".into(),
            updated_at: "2024-05-02T12:00:00.000Z".into(),
        }],
        bookmarks: vec![ExportBookmark {
            id: "b1".into(),
            chapter_title: "Ch".into(),
            paragraph_id: "p1".into(),
            char_offset: 3,
            snippet: "snip".into(),
            created_at: "2024-05-01T12:00:00.000Z".into(),
        }],
        image_highlights: vec![
            ExportImageHighlight {
                id: "i1".into(),
                target_kind: "page".into(),
                figure_id: None,
                page_number: 3,
                left: 0.123456,
                top: 0.2,
                width: 0.5,
                height: 0.333333,
                label: String::new(),
                note: Some("  note line  ".into()),
                created_at: "2024-05-01T12:00:00.000Z".into(),
                updated_at: "2024-05-01T12:00:00.000Z".into(),
            },
            ExportImageHighlight {
                id: "i2".into(),
                target_kind: "figure".into(),
                figure_id: Some("fig1".into()),
                page_number: 4,
                left: 0.0,
                top: 0.0,
                width: 1.0,
                height: 1.0,
                label: "Figure label".into(),
                note: None,
                created_at: "2024-05-01T12:00:00.000Z".into(),
                updated_at: "2024-05-01T12:00:00.000Z".into(),
            },
        ],
        reading_position: Some(ExportPosition {
            chapter_title: "".into(),
            paragraph_id: "p1".into(),
            char_offset: 0,
            percent: 0.999,
            finished: true,
        }),
        listening_position: Some(ExportPosition {
            chapter_title: "Ch".into(),
            paragraph_id: "p2".into(),
            char_offset: 5,
            percent: -1.0,
            finished: false,
        }),
    };
    let md = build_annotation_markdown(&data, AnnotationExportOptions::default());
    assert!(md.contains("# Book &lt;1&gt; \\*x\\*"));
    assert!(md.contains("a\\_b &lt;tag&gt;"));
    assert!(md.contains("\\- note\nline two"));
    assert!(md.contains("Figure label (page 4)"));
    assert!(md.contains("- Reading: Reading position (100%, finished)"));
    assert!(md.contains("- Listening: Ch (0%)"));

    let no_pos = AnnotationExportOptions {
        include_positions: false,
        include_image_highlights: false,
        ..Default::default()
    };
    let md_small = build_annotation_markdown(&data, no_pos);
    assert!(!md_small.contains("## Positions"));
    assert!(!md_small.contains("## Image highlights"));

    let json_text = build_annotation_json(&data, AnnotationExportOptions::default());
    let parsed: serde_json::Value = serde_json::from_str(&json_text).unwrap();
    assert_eq!(parsed["book"]["author"], "  ");
    assert_eq!(parsed["imageHighlights"][0]["targetKind"], "page");
    assert_eq!(parsed["imageHighlights"][0]["rect"]["left"], 0.1235);
    assert_eq!(parsed["imageHighlights"][0]["note"], "  note line  ");
    assert_eq!(parsed["positions"]["reading"]["finished"], true);
    assert!(parsed["positions"]["listening"].get("finished").is_none());
    assert_eq!(parsed["positions"]["listening"]["percent"], -1.0);
    let json_no_sections = build_annotation_json(
        &AnnotationExportData {
            book_title: "T".into(),
            ..Default::default()
        },
        AnnotationExportOptions {
            include_highlights: false,
            include_notes: false,
            include_bookmarks: false,
            include_image_highlights: false,
            include_positions: false,
        },
    );
    let parsed_no: serde_json::Value = serde_json::from_str(&json_no_sections).unwrap();
    assert!(parsed_no.get("highlights").is_none());
    assert!(parsed_no.get("positions").is_none());

    let plain = build_annotation_plain_text(&data, AnnotationExportOptions::default());
    assert!(plain.contains("Book <1> *x*"));
    assert!(plain.contains("  On: \"ctx\""));
    assert!(plain.contains("  - Highlighted 2024-05-01T12:00:00.000Z"));
    assert!(plain.contains("POSITIONS\n  - Reading: Reading position (100%, finished)"));
    let plain_empty = build_annotation_plain_text(
        &AnnotationExportData::default(),
        AnnotationExportOptions::default(),
    );
    assert!(plain_empty.starts_with("Untitled\nExported \n\nHIGHLIGHTS\nNone."));
    assert!(plain_empty.contains("No saved positions."));

    let html = build_annotation_html(&data, AnnotationExportOptions::default());
    assert!(html.contains("<title>Book &lt;1&gt; *x* — Goosh annotations</title>"));
    assert!(html.contains("<blockquote>a_b &lt;tag&gt;</blockquote>"));
    assert!(html.contains("<p>note line</p>"));
    assert!(html.contains("<li>Reading: Reading position (100%, finished)</li>"));
    assert!(html.contains("<li>Listening: Ch (0%)</li>"));
    assert!(html.contains("</body>"));
    assert!(html.contains("</html>"));
    assert_eq!(escape_html_text("&<>\"'"), "&amp;&lt;&gt;&quot;&#39;");
}

#[test]
fn backup_validation_edges() {
    assert!(!parse_backup_json("not json").valid);
    assert_eq!(
        parse_backup_json(r#"{"format":"goosh.backup"}"#).errors,
        vec!["The backup version is missing or invalid."]
    );
    let bad_version = parse_backup_json(r#"{"format":"goosh.backup","version":4,"data":{}}"#);
    assert_eq!(
        bad_version.errors[0],
        "This backup uses version 4. This version of Goosh supports backup versions 1, 2, 3."
    );
    let missing_data = parse_backup_json(r#"{"format":"goosh.backup","version":1}"#);
    assert_eq!(
        missing_data.errors,
        vec!["The backup is missing its data section."]
    );

    let bad = json!({
        "format": "goosh.backup",
        "version": 1,
        "exportedAt": 123,
        "data": {
            "books": "nope",
            "readingPositions": [{
                "bookId": "b",
                "chapterId": "",
                "paragraphId": "",
                "charOffset": -1,
                "percent": 2,
                "finished": "yes",
                "updatedAt": "not-a-date"
            }],
            "listeningPositions": [{
                "bookId": "b",
                "chapterId": "",
                "paragraphId": "",
                "charOffset": 0,
                "percent": 0.5,
                "updatedAt": "2024-01-01T00:00:00Z"
            }],
            "highlights": [{
                "id": "h",
                "bookId": "b",
                "chapterId": "",
                "paragraphId": "",
                "startOffset": 5,
                "endOffset": 2,
                "color": "",
                "createdAt": "2024-01-01T00:00:00Z",
                "updatedAt": "2024-01-01T00:00:00Z"
            }],
            "bookmarks": [{"id": "a", "bookId": "b", "chapterId": "", "paragraphId": "", "charOffset": 0, "createdAt": "2024-01-01T00:00:00Z"}],
            "notes": [{"id": "n", "bookId": "b", "chapterId": "", "paragraphId": "", "startOffset": 0, "endOffset": 1, "content": "ok", "createdAt": "2024-01-01T00:00:00Z", "updatedAt": "2024-01-01T00:00:00Z"}],
            "imageHighlights": [{
                "id": "i", "bookId": "b", "targetKind": "bad", "figureId": 3, "pageNumber": 1,
                "left": 0.1, "top": 0.1, "width": 0, "height": 0.2, "note": 5,
                "createdAt": "2024-01-01T00:00:00Z", "updatedAt": "2024-01-01T00:00:00Z"
            }],
            "collections": [{"id": "c", "name": "N", "createdAt": "2024-01-01T00:00:00Z", "updatedAt": "2024-01-01T00:00:00Z"}],
            "collectionBooks": [{"collectionId": "c", "bookId": "b", "addedAt": "2024-01-01T00:00:00Z"}],
            "readingQueue": [{"bookId": "b", "position": 0, "addedAt": "2024-01-01T00:00:00Z"}],
            "settings": {"readerJson": "[]", "ttsJson": "{bad", "textFilterJson": 5}
        }
    });
    let parsed = parse_backup_json(&bad.to_string());
    assert!(!parsed.valid);
    for expected in [
        "data.books must be a list.",
        "readingPositions.charOffset is out of range.",
        "readingPositions.percent is out of range.",
        "readingPositions.finished is invalid.",
        "readingPositions.updatedAt is not a valid date.",
        "highlights range is invalid.",
        "imageHighlights.targetKind is invalid.",
        "imageHighlights.figureId is invalid.",
        "imageHighlights rectangle is invalid.",
        "imageHighlights.note is invalid.",
        "settings.readerJson must be a JSON object.",
        "settings.ttsJson is not valid JSON.",
        "settings.textFilterJson is invalid.",
        "exportedAt is invalid.",
    ] {
        assert!(
            parsed.errors.iter().any(|e| e == expected),
            "missing error {expected:?} in {:?}",
            parsed.errors
        );
    }
    assert!(!bad_version.valid);

    // Minimal valid backup with bad array entries still surfaces validation errors.
    let minimal_bad = json!({
        "format": "goosh.backup",
        "version": 1,
        "data": {
            "books": [{"id": "b1", "title": "", "author": "", "pageCount": -1, "sourceFileName": "", "addedAt": "bad-date"}],
            "highlights": [{"id": "h", "bookId": "b1", "chapterId": "", "paragraphId": "", "startOffset": 5, "endOffset": 2, "color": "", "createdAt": "2024-01-01T00:00:00Z", "updatedAt": "2024-01-01T00:00:00Z"}],
            "imageHighlights": [{"id": "i", "bookId": "b1", "targetKind": "bad", "pageNumber": 0, "left": 0.1, "top": 0.1, "width": 0, "height": 0.2, "note": 5, "createdAt": "2024-01-01T00:00:00Z", "updatedAt": "2024-01-01T00:00:00Z"}],
            "settings": {"readerJson": "[]", "ttsJson": "{bad", "textFilterJson": 5}
        }
    });
    let errors = parse_backup_json(&minimal_bad.to_string()).errors;
    for expected in [
        "books[0].addedAt is not a valid date.",
        "books[0].pageCount is out of range.",
        "highlights range is invalid.",
        "imageHighlights.targetKind is invalid.",
        "imageHighlights.pageNumber is out of range.",
        "imageHighlights rectangle is invalid.",
        "imageHighlights.note is invalid.",
        "settings.readerJson must be a JSON object.",
        "settings.ttsJson is not valid JSON.",
        "settings.textFilterJson is invalid.",
    ] {
        assert!(
            errors.iter().any(|e| e == expected),
            "missing error {expected:?} in {errors:?}"
        );
    }

    // Build/parse roundtrip including sensitive key stripping and all collections.
    let data = BackupData {
        exported_at: Some("2024-05-01T12:00:00.000Z".into()),
        books: vec![goosh_core::export::BackupBook {
            id: "b1".into(),
            format: "pdf".into(),
            title: "T".into(),
            author: "A".into(),
            page_count: 3,
            source_file_name: "a.pdf".into(),
            added_at: "2024-01-01T00:00:00.000Z".into(),
            last_opened_at: None,
            content: None,
            word_count: None,
            source_refs: vec![],
        }],
        bookmarks: vec![goosh_core::export::BackupBookmark {
            id: "bm".into(),
            book_id: "b1".into(),
            chapter_id: "c".into(),
            paragraph_id: "p".into(),
            char_offset: 4,
            created_at: "2024-01-01T00:00:00.000Z".into(),
        }],
        reader_json: Some(
            r#"{"fontSize":18,"apiKey":"secret","nested":{"token":"x","ok":1}}"#.into(),
        ),
        ..Default::default()
    };
    let exported = build_backup_json("2024-06-01T00:00:00.000Z", &data);
    let value: serde_json::Value = serde_json::from_str(&exported).unwrap();
    assert_eq!(
        value["data"]["settings"]["readerJson"],
        r#"{"fontSize":18,"nested":{"ok":1}}"#
    );
    assert!(!exported.contains("secret"));
    let re = parse_backup_json(&exported);
    assert!(re.valid, "errors: {:?}", re.errors);
    assert_eq!(re.total_records, 2);
    assert_eq!(re.data.unwrap().books[0].title, "T");

    let empty = BackupData::default();
    let empty_json = build_backup_json("2024-06-01T00:00:00.000Z", &empty);
    let reparsed = parse_backup_json(&empty_json);
    assert!(reparsed.valid);
    assert_eq!(reparsed.total_records, 0);
}
