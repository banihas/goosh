//! Native micro-benchmark harness for goosh-core.
//! Run: `cargo run --release -p goosh-core --example bench`

use std::collections::HashMap;
use std::time::Instant;

use goosh_core::chunking::{
    build_narration_units, build_tts_segments, paginate_entries, split_speech_utterances,
    split_text_offsets, PaginationEntry, ReaderPaginationSettings,
};
use goosh_core::export::{
    build_annotation_markdown, AnnotationExportData, AnnotationExportOptions,
};
use goosh_core::extraction::{
    build_structure, classify_structural, layout_page_blocks, ExtractedBlock, LayoutLine,
    OutlineItem,
};
use goosh_core::hash::tts_cache_key;
use goosh_core::search::{search_normalized, search_paragraphs};
use goosh_core::sync::{
    build_push_batch, compute_change_set, LocalBook, LocalSettings, LocalSyncState, RemoteSyncPull,
};
use goosh_core::text_filter::{filter_paragraph_text, filter_paragraph_text_only};
use goosh_core::types::{
    Paragraph, ParagraphKind, ParagraphLayout, StoredChapter, StructuralCategory,
    TextFilterSettings,
};

fn make_chapters() -> Vec<StoredChapter> {
    let mut chapters = Vec::new();
    let mut order = 0usize;
    for c in 0..8 {
        let mut paragraphs = Vec::new();
        for p in 0..40 {
            let kind = if p == 0 {
                ParagraphKind::Heading
            } else if p % 17 == 0 {
                ParagraphKind::Quote
            } else {
                ParagraphKind::Body
            };
            let url = if order % 4 == 0 {
                "See https://example.com/docs/page for details. "
            } else {
                ""
            };
            let text = format!(
                "Paragraph {order} explains the architecture of the reading room (with a small parenthetical aside) and continues with enough words to form several sentences. {url}The second sentence contains \"quoted speech\" and numbers like 42. The final sentence closes the paragraph."
            );
            let layout = if p % 5 == 0 {
                Some(ParagraphLayout {
                    structural: Some(if p % 10 == 0 {
                        vec![StructuralCategory::FigureCaption]
                    } else {
                        vec![StructuralCategory::HeaderFooterFootnote]
                    }),
                    ..Default::default()
                })
            } else {
                None
            };
            paragraphs.push(Paragraph {
                id: format!("b-p{order}"),
                document_id: "book1".into(),
                chapter_id: format!("b-c{c}"),
                order_index: order as i64,
                kind,
                text,
                source_page: c + 1,
                layout,
            });
            order += 1;
        }
        chapters.push(StoredChapter {
            id: format!("b-c{c}"),
            document_id: "book1".into(),
            title: format!("Chapter {}", c + 1),
            order_index: c as i64,
            start_page: c + 1,
            paragraphs,
        });
    }
    chapters
}

fn make_lines(page: i32) -> Vec<LayoutLine> {
    let mut lines = Vec::new();
    for i in 0..36 {
        let is_code = (24..32).contains(&i);
        let text = if is_code {
            if i == 24 {
                "def process(items):".to_string()
            } else if i == 25 {
                "return [x * 2 for x in items]".to_string()
            } else {
                format!("value_{i} = compute({i}, {})", i + 1)
            }
        } else if i == 20 {
            "Section heading with a somewhat longer title here".to_string()
        } else {
            format!(
                "Line {i} of page {page} contains ordinary prose words and punctuation for layout analysis."
            )
        };
        let font_size = if i == 20 { 18.0 } else { 10.0 };
        let left = if is_code && i > 24 { 88.0 } else { 60.0 };
        let top = 100.0 + i as f64 * 14.0;
        lines.push(LayoutLine {
            right: left + text.len() as f64 * 4.6,
            text,
            left,
            top,
            bottom: top + font_size,
            height: font_size,
            font_size,
            column: 0,
            vertical: false,
            mono: false,
            bold: false,
            wide_gaps: if i == 12 || i == 13 { 2 } else { 0 },
            super_sub_runs: Vec::new(),
            vertical_runs: Vec::new(),
        });
    }
    lines
}

fn bench<T>(name: &str, iterations: usize, mut f: impl FnMut() -> T) -> f64 {
    for _ in 0..(iterations / 4).max(2) {
        std::hint::black_box(f());
    }
    let mut samples = Vec::new();
    for _ in 0..5 {
        let start = Instant::now();
        for _ in 0..iterations {
            std::hint::black_box(f());
        }
        samples.push(start.elapsed().as_secs_f64() * 1000.0 / iterations as f64);
    }
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let median = samples[samples.len() / 2];
    println!("{name:<46} {median:.4} ms/op");
    median
}

fn main() {
    let chapters = make_chapters();
    let default_filter = TextFilterSettings::default();
    let filtered = TextFilterSettings {
        skip_round_brackets: true,
        skip_urls: true,
        skip_figure_captions: true,
        ..Default::default()
    };
    let paragraphs: Vec<Paragraph> = chapters
        .iter()
        .flat_map(|c| c.paragraphs.iter().cloned())
        .collect();

    println!("Workload: 8 chapters / 320 paragraphs, 12 pages / 432 lines");
    bench("text filter full x320", 200, || {
        paragraphs
            .iter()
            .map(|p| {
                let layout = p.layout.clone().unwrap_or_default();
                filter_paragraph_text(&p.text, &layout, &filtered)
            })
            .count()
    });
    bench("text filter text-only x320", 200, || {
        paragraphs
            .iter()
            .map(|p| {
                let layout = p.layout.clone().unwrap_or_default();
                filter_paragraph_text_only(&p.text, &layout, &filtered)
            })
            .count()
    });
    bench("buildNarrationUnits default", 200, || {
        build_narration_units("book1", &chapters, &default_filter)
    });
    bench("buildNarrationUnits filtered", 200, || {
        build_narration_units("book1", &chapters, &filtered)
    });

    let titles: HashMap<String, String> = chapters
        .iter()
        .map(|c| (c.id.clone(), c.title.clone()))
        .collect();
    let layouts: HashMap<String, ParagraphLayout> = HashMap::new();
    bench("buildTtsSegments filtered", 100, || {
        build_tts_segments(&paragraphs, &titles, &layouts, &filtered)
    });

    let pages: Vec<Vec<LayoutLine>> = (1..=12).map(make_lines).collect();
    let stats = goosh_core::extraction::PageLayoutStats {
        median_font_size: 10.0,
        median_spacing: 14.0,
    };
    bench("layoutPageBlocks x12", 100, || {
        for (i, lines) in pages.iter().enumerate() {
            std::hint::black_box(layout_page_blocks(lines, i as i32 + 1, 600.0, 800.0, stats));
        }
    });
    let blocks: Vec<ExtractedBlock> = pages
        .iter()
        .enumerate()
        .flat_map(|(i, lines)| layout_page_blocks(lines, i as i32 + 1, 600.0, 800.0, stats))
        .collect();
    bench("classifyStructural x blocks", 200, || {
        classify_structural(&blocks, 12)
    });
    let outline: Vec<OutlineItem> = chapters
        .iter()
        .enumerate()
        .map(|(i, c)| OutlineItem {
            title: c.title.clone(),
            depth: 0,
            page: i as i32 + 1,
        })
        .collect();
    bench("buildStructure", 200, || {
        build_structure(&blocks, &outline, "book1")
    });

    bench("searchParagraphs x320", 100, || {
        search_paragraphs(&paragraphs, "reading room", &titles, 100)
    });
    bench("searchNormalized", 1000, || {
        search_normalized("Café naïve résumé 東京", "cafe")
    });

    let entries: Vec<PaginationEntry> = paragraphs
        .iter()
        .map(|p| PaginationEntry {
            id: p.id.clone(),
            is_figure: false,
            kind: p.kind,
            text: p.text.clone(),
        })
        .collect();
    let pagination_settings = ReaderPaginationSettings::default();
    bench("paginateEntries x320", 1000, || {
        paginate_entries(&entries, &pagination_settings, 30)
    });
    let long = "One sentence. ".repeat(300);
    bench("splitTextOffsets 1200", 1000, || {
        split_text_offsets(&long, 1200)
    });
    bench("splitSpeechUtterances 180", 1000, || {
        split_speech_utterances(&long, 180)
    });

    let mut state = LocalSyncState::default();
    for (i, chapter) in chapters.iter().enumerate() {
        state.books.insert(
            chapter.id.clone(),
            LocalBook {
                id: chapter.id.clone(),
                title: chapter.title.clone(),
                author: "Author".into(),
                page_count: 10,
                source_file_name: "book.pdf".into(),
                added_at: "2024-01-01T00:00:00.000Z".into(),
                dirty: i % 2 == 0,
                ..Default::default()
            },
        );
    }
    state.settings = LocalSettings {
        reader_json: r#"{"fontSize":18,"pageLayout":"twoPage"}"#.into(),
        tts_json: "{}".into(),
        updated_at: String::new(),
        dirty: true,
    };
    let remote = RemoteSyncPull::default();
    bench("sync buildPushBatch", 1000, || build_push_batch(&state));
    bench("sync computeChangeSet", 1000, || {
        compute_change_set(&state, &remote)
    });

    bench("ttsCacheKey", 10000, || {
        tts_cache_key("elevenlabs", "model", Some("voice"), "Hello world.")
    });
    let export_data = AnnotationExportData {
        book_title: "Book".into(),
        book_author: "Author".into(),
        exported_at: "2024-05-01T12:00:00.000Z".into(),
        ..Default::default()
    };
    bench("annotation markdown", 10000, || {
        build_annotation_markdown(&export_data, AnnotationExportOptions::default())
    });
}
