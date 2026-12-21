//! Text Filter port of `apps/web/src/lib/textFilter.ts` and
//! `lib/features/tts/narration_text_filter.dart`.
//!
//! All offsets are UTF-16 code units, matching JavaScript/Dart string
//! indexing, so highlight and bookmark offsets stay aligned across platforms.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::types::{
    FilteredParagraphText, FilteredTextRun, ParagraphLayout, StructuralCategory,
    TextFilterSettings, TextFilterSummary,
};
use crate::util::{js_trim, utf16_len, utf16_to_string};

pub const MAX_MARGIN_PERCENT: f64 = 45.0;

fn clamp_margin(value: f64) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    value.clamp(0.0, MAX_MARGIN_PERCENT)
}

pub fn normalize_text_filter(settings: &mut TextFilterSettings) {
    settings.margin_top = clamp_margin(settings.margin_top);
    settings.margin_bottom = clamp_margin(settings.margin_bottom);
    settings.margin_left = clamp_margin(settings.margin_left);
    settings.margin_right = clamp_margin(settings.margin_right);
}

/// Decode persisted settings safely, matching `decodeTextFilter(raw: unknown)`.
pub fn decode_text_filter(raw: &Value) -> TextFilterSettings {
    let Some(source) = raw.as_object() else {
        return TextFilterSettings::default();
    };
    let flag = |key: &str| source.get(key).and_then(Value::as_bool) == Some(true);
    let margin = |key: &str| {
        source
            .get(key)
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite())
            .unwrap_or(0.0)
    };
    let mut settings = TextFilterSettings {
        skip_round_brackets: flag("skipRoundBrackets"),
        skip_square_brackets: flag("skipSquareBrackets"),
        skip_curly_brackets: flag("skipCurlyBrackets"),
        skip_urls: flag("skipUrls"),
        skip_superscripts_subscripts: flag("skipSuperscriptsSubscripts"),
        skip_vertical_text: flag("skipVerticalText"),
        skip_headers_footers_footnotes: flag("skipHeadersFootersFootnotes"),
        skip_figures_images: flag("skipFiguresImages"),
        skip_figure_captions: flag("skipFigureCaptions"),
        skip_tables_charts_graphs: flag("skipTablesChartsGraphs"),
        skip_table_chart_graph_captions: flag("skipTableChartGraphCaptions"),
        skip_math_formulas: flag("skipMathFormulas"),
        margin_top: margin("marginTop"),
        margin_bottom: margin("marginBottom"),
        margin_left: margin("marginLeft"),
        margin_right: margin("marginRight"),
    };
    normalize_text_filter(&mut settings);
    settings
}

pub fn summarize_text_filter(s: &TextFilterSettings) -> TextFilterSummary {
    let has_skip_text_filters = s.skip_round_brackets
        || s.skip_square_brackets
        || s.skip_curly_brackets
        || s.skip_urls
        || s.skip_superscripts_subscripts
        || s.skip_vertical_text;
    let has_ai_filters = s.skip_headers_footers_footnotes
        || s.skip_figures_images
        || s.skip_figure_captions
        || s.skip_tables_charts_graphs
        || s.skip_table_chart_graph_captions
        || s.skip_math_formulas;
    let has_margins =
        s.margin_top > 0.0 || s.margin_bottom > 0.0 || s.margin_left > 0.0 || s.margin_right > 0.0;
    TextFilterSummary {
        has_skip_text_filters,
        has_ai_filters,
        has_margins,
        is_default: !has_skip_text_filters && !has_ai_filters && !has_margins,
    }
}

fn run_is_gap(run: &FilteredTextRun) -> bool {
    run.original_end <= run.original_start
}

/// Original paragraph ranges for filtered range `[filteredStart, filteredEnd)`.
pub fn original_ranges(
    filtered: &FilteredParagraphText,
    filtered_start: usize,
    filtered_end: usize,
) -> Vec<(usize, usize)> {
    if filtered_end <= filtered_start || filtered.runs.is_empty() {
        return Vec::new();
    }
    let mut result: Vec<(usize, usize)> = Vec::new();
    for run in &filtered.runs {
        if run_is_gap(run) {
            continue;
        }
        let a = filtered_start.max(run.filtered_start);
        let b = filtered_end.min(run.filtered_end);
        if b <= a {
            continue;
        }
        let span_len = run.original_end - run.original_start;
        let orig_a = run.original_start + (a - run.filtered_start).min(span_len);
        let orig_b = run.original_start + (b - run.filtered_start).min(span_len);
        if orig_b <= orig_a {
            continue;
        }
        if let Some(last) = result.last_mut() {
            if last.1 == orig_a {
                last.1 = orig_b;
                continue;
            }
        }
        result.push((orig_a, orig_b));
    }
    result
}

pub fn original_range(
    filtered: &FilteredParagraphText,
    filtered_start: usize,
    filtered_end: usize,
) -> Option<(usize, usize)> {
    let ranges = original_ranges(filtered, filtered_start, filtered_end);
    if ranges.is_empty() {
        return None;
    }
    Some((ranges[0].0, ranges[ranges.len() - 1].1))
}

/// Maps an original paragraph offset to a filtered offset. Offsets inside a
/// skipped span advance to the next kept text; returns `None` when nothing
/// remains after the offset.
pub fn filtered_offset_for_original(
    filtered: &FilteredParagraphText,
    original_offset: usize,
) -> Option<usize> {
    if filtered.runs.is_empty() {
        return None;
    }
    for run in &filtered.runs {
        if run_is_gap(run) {
            continue;
        }
        if original_offset >= run.original_start && original_offset < run.original_end {
            return Some(run.filtered_start + (original_offset - run.original_start));
        }
    }
    for run in &filtered.runs {
        if run_is_gap(run) {
            continue;
        }
        if run.original_start >= original_offset {
            return Some(run.filtered_start);
        }
    }
    None
}

/// Maps a filtered offset to an original paragraph offset (Dart parity).
pub fn original_offset_for_filtered(
    filtered: &FilteredParagraphText,
    filtered_offset: usize,
) -> Option<usize> {
    if filtered.runs.is_empty() {
        return None;
    }
    for run in &filtered.runs {
        if filtered_offset >= run.filtered_start && filtered_offset < run.filtered_end {
            if run_is_gap(run) {
                return Some(run.original_start);
            }
            let delta = filtered_offset - run.filtered_start;
            return Some((run.original_start + delta).clamp(run.original_start, run.original_end));
        }
    }
    for run in filtered.runs.iter().rev() {
        if !run_is_gap(run) && filtered_offset >= run.filtered_end {
            return Some(run.original_end);
        }
    }
    None
}

fn on_category(layout: &ParagraphLayout, category: StructuralCategory, enabled: bool) -> bool {
    enabled && layout.has_category(category)
}

/// AI Filter (PDF) toggles exclude a whole paragraph from narration.
pub fn is_paragraph_excluded_by_ai_filters(
    layout: &ParagraphLayout,
    settings: &TextFilterSettings,
) -> bool {
    if layout.structural_categories().is_empty() {
        return false;
    }
    on_category(
        layout,
        StructuralCategory::HeaderFooterFootnote,
        settings.skip_headers_footers_footnotes,
    ) || on_category(
        layout,
        StructuralCategory::FigureImage,
        settings.skip_figures_images,
    ) || on_category(
        layout,
        StructuralCategory::FigureCaption,
        settings.skip_figure_captions,
    ) || on_category(
        layout,
        StructuralCategory::TableChartGraph,
        settings.skip_tables_charts_graphs,
    ) || on_category(
        layout,
        StructuralCategory::TableChartGraphCaption,
        settings.skip_table_chart_graph_captions,
    ) || on_category(
        layout,
        StructuralCategory::MathFormula,
        settings.skip_math_formulas,
    )
}

#[inline]
fn is_filter_whitespace(unit: u16) -> bool {
    matches!(unit, 0x20 | 0x0A | 0x0D | 0x09 | 0x00A0 | 0x2003 | 0x2009)
}

const UNICODE_SUPER_SUB_EXTRA: &[u16] = &[
    0x00b2, 0x00b3, 0x00b9, 0x207a, 0x207b, 0x207c, 0x207d, 0x207e, 0x207f, 0x208a, 0x208b, 0x208c,
    0x208d, 0x208e, 0x2090, 0x2091, 0x2092, 0x2093, 0x2095, 0x2096, 0x2097, 0x2098, 0x2099, 0x209a,
    0x209b, 0x209c,
];

#[inline]
fn is_unicode_super_subscript(code: u16) -> bool {
    (0x2070..=0x2079).contains(&code)
        || (0x2080..=0x2089).contains(&code)
        || UNICODE_SUPER_SUB_EXTRA.contains(&code)
}

static URL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:(?:https?://)|(?:www\.))[^\s<>'()\[\]{}]+"#).expect("url regex")
});

/// Byte offset -> UTF-16 offset map for regex matches on `&str`.
fn byte_to_utf16_map(s: &str) -> Vec<usize> {
    let mut map = vec![0usize; s.len() + 1];
    let mut u16_pos = 0usize;
    let mut last_end = 0usize;
    for (byte, ch) in s.char_indices() {
        for slot in map.iter_mut().take(byte).skip(last_end) {
            *slot = u16_pos;
        }
        map[byte] = u16_pos;
        u16_pos += ch.len_utf16();
        last_end = byte + ch.len_utf8();
    }
    for slot in map.iter_mut().skip(last_end) {
        *slot = u16_pos;
    }
    map
}

/// Filters one paragraph's text for narration according to settings and its
/// persisted layout. Inline skips, structural exclusions and margins are
/// applied in one deterministic pass. Displayed text is never altered.
pub fn filter_paragraph_text(
    text: &str,
    layout: &ParagraphLayout,
    settings: &TextFilterSettings,
) -> FilteredParagraphText {
    filter_paragraph_text_inner(text, layout, settings, true)
}

/// Filters text without building the filtered-to-original offset runs. Used
/// by UI summaries that only need the filtered string.
pub fn filter_paragraph_text_only(
    text: &str,
    layout: &ParagraphLayout,
    settings: &TextFilterSettings,
) -> String {
    filter_paragraph_text_inner(text, layout, settings, false).text
}

fn filter_paragraph_text_inner(
    text: &str,
    layout: &ParagraphLayout,
    settings: &TextFilterSettings,
    include_runs: bool,
) -> FilteredParagraphText {
    let units: Vec<u16> = text.encode_utf16().collect();
    let len = units.len();
    if len == 0 {
        return FilteredParagraphText::default();
    }
    if is_paragraph_excluded_by_ai_filters(layout, settings) {
        return FilteredParagraphText::default();
    }
    let mut exclusions: Vec<(usize, usize)> = Vec::new();
    let mut add_range = |start: usize, end: usize| {
        let a = start.min(len);
        let b = end.min(len);
        if b > a {
            exclusions.push((a, b));
        }
    };

    // Bracket groups: match nested pairs, keep unmatched delimiters safely.
    if settings.skip_round_brackets || settings.skip_square_brackets || settings.skip_curly_brackets
    {
        let mut enabled_open = Vec::new();
        if settings.skip_round_brackets {
            enabled_open.push(b'(' as u16);
        }
        if settings.skip_square_brackets {
            enabled_open.push(b'[' as u16);
        }
        if settings.skip_curly_brackets {
            enabled_open.push(b'{' as u16);
        }
        let mut stack: Vec<(u16, usize)> = Vec::new();
        for (i, &ch) in units.iter().enumerate() {
            let open = matches!(ch, 0x28 | 0x5B | 0x7B);
            let close_wanted = match ch {
                0x29 => Some(0x28),
                0x5D => Some(0x5B),
                0x7D => Some(0x7B),
                _ => None,
            };
            if open {
                stack.push((ch, i));
            } else if let Some(wanted) = close_wanted {
                let mut found: Option<usize> = None;
                for s in (0..stack.len()).rev() {
                    if stack[s].0 == wanted {
                        found = Some(s);
                        break;
                    }
                }
                if let Some(match_idx) = found {
                    let (open_ch, open_idx) = stack[match_idx];
                    stack.truncate(match_idx);
                    if enabled_open.contains(&open_ch) {
                        add_range(open_idx, i + 1);
                    }
                }
            }
        }
    }

    // URLs: complete http(s)/www URLs without swallowing trailing punctuation.
    if settings.skip_urls {
        let map = byte_to_utf16_map(text);
        for m in URL_RE.find_iter(text) {
            let start = map[m.start()];
            let end_byte = map[m.end()];
            let mut end = end_byte;
            while end > start && matches!(units[end - 1], 0x2E | 0x2C | 0x3B | 0x3A | 0x21 | 0x3F) {
                end -= 1;
            }
            let candidate = utf16_to_string(&units[start..end]);
            let lower = candidate.to_ascii_lowercase();
            let candidate_len = end - start;
            let has_host = (lower.starts_with("http://") && candidate_len > 7)
                || (lower.starts_with("https://") && candidate_len > 8)
                || (lower.starts_with("www.") && candidate_len > 4);
            if has_host {
                add_range(start, end);
            }
        }
    }

    // Superscripts and subscripts from geometry metadata plus Unicode runs.
    if settings.skip_superscripts_subscripts {
        for run in layout.super_sub() {
            add_range(run.start, run.end);
        }
        for (i, &unit) in units.iter().enumerate() {
            if is_unicode_super_subscript(unit) {
                add_range(i, i + 1);
            }
        }
    }

    // Vertically oriented/rotated text spans.
    if settings.skip_vertical_text {
        if layout.vertical {
            add_range(0, len);
        }
        for run in layout.vertical_runs() {
            add_range(run.start, run.end);
        }
    }

    // Custom page margins (percent of page dimension, normalized 0..1).
    if settings.margin_top > 0.0
        || settings.margin_bottom > 0.0
        || settings.margin_left > 0.0
        || settings.margin_right > 0.0
    {
        let inner_left = settings.margin_left / 100.0;
        let inner_right = 1.0 - settings.margin_right / 100.0;
        let inner_top = settings.margin_top / 100.0;
        let inner_bottom = 1.0 - settings.margin_bottom / 100.0;
        let inside = |x: f64, y: f64| {
            x >= inner_left && x <= inner_right && y >= inner_top && y <= inner_bottom
        };
        if !layout.spans.is_empty() {
            for span in &layout.spans {
                let cx = (span.left + span.right) / 2.0;
                let cy = (span.top + span.bottom) / 2.0;
                if !inside(cx, cy) {
                    add_range(span.start, span.end);
                }
            }
        } else if let Some(bounds) = layout.bounds {
            let cx = (bounds[0] + bounds[2]) / 2.0;
            let cy = (bounds[1] + bounds[3]) / 2.0;
            if !inside(cx, cy) {
                add_range(0, len);
            }
        }
    }

    if exclusions.is_empty() {
        return FilteredParagraphText {
            text: text.to_string(),
            runs: if include_runs {
                vec![FilteredTextRun {
                    filtered_start: 0,
                    filtered_end: len,
                    original_start: 0,
                    original_end: len,
                }]
            } else {
                Vec::new()
            },
        };
    }

    exclusions.sort_by_key(|r| r.0);
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for range in exclusions {
        if let Some(last) = merged.last_mut() {
            if range.0 <= last.1 {
                if range.1 > last.1 {
                    last.1 = range.1;
                }
                continue;
            }
        }
        merged.push(range);
    }

    let mut chars: Vec<u16> = Vec::with_capacity(len);
    let mut char_starts: Vec<usize> = Vec::with_capacity(len);
    let mut char_ends: Vec<usize> = Vec::with_capacity(len);
    let mut exclusion_index = 0usize;
    let mut is_excluded = |index: usize| -> bool {
        while exclusion_index < merged.len() && index >= merged[exclusion_index].1 {
            exclusion_index += 1;
        }
        exclusion_index < merged.len() && index >= merged[exclusion_index].0
    };

    for (i, &ch) in units.iter().enumerate() {
        if is_excluded(i) {
            continue;
        }
        if is_filter_whitespace(ch) {
            if !chars.is_empty() && *chars.last().unwrap() != 0x20 {
                chars.push(0x20);
                if include_runs {
                    char_starts.push(i);
                    char_ends.push(i);
                }
            }
        } else {
            chars.push(ch);
            if include_runs {
                char_starts.push(i);
                char_ends.push(i + 1);
            }
        }
    }
    while chars.last() == Some(&0x20) {
        chars.pop();
        if include_runs {
            char_starts.pop();
            char_ends.pop();
        }
    }
    let mut i = 0usize;
    while i + 1 < chars.len() {
        let next = chars[i + 1] as u32;
        let next_char = char::from_u32(next).unwrap_or('\0');
        if chars[i] == 0x20 && ".,;:!?)]}%".contains(next_char) {
            chars.remove(i);
            if include_runs {
                char_starts.remove(i);
                char_ends.remove(i);
            }
        } else {
            i += 1;
        }
    }

    let filtered_text = utf16_to_string(&chars);
    if !include_runs {
        return FilteredParagraphText {
            text: filtered_text,
            runs: Vec::new(),
        };
    }
    let mut runs: Vec<FilteredTextRun> = Vec::new();
    let mut index = 0usize;
    while index < chars.len() {
        let os = char_starts[index];
        let oe = char_ends[index];
        let mut end = index + 1;
        if oe > os {
            while end < chars.len()
                && char_ends[end] > char_starts[end]
                && char_starts[end] == char_ends[end - 1]
            {
                end += 1;
            }
        }
        runs.push(FilteredTextRun {
            filtered_start: index,
            filtered_end: end,
            original_start: os,
            original_end: char_ends[end - 1],
        });
        index = end;
    }
    FilteredParagraphText {
        text: filtered_text,
        runs,
    }
}

/// UTF-16 length helper used by callers validating offsets.
pub fn text_len(text: &str) -> usize {
    utf16_len(text)
}

/// True when filtered text has no non-whitespace content (JS `text.trim().length === 0`).
pub fn filtered_is_empty(filtered: &FilteredParagraphText) -> bool {
    js_trim(&filtered.text).is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_nested_brackets() {
        let text = "Alpha (outer (inner) still) omega [keep] unmatched ( open.";
        let settings = TextFilterSettings {
            skip_round_brackets: true,
            ..Default::default()
        };
        let out = filter_paragraph_text(text, &ParagraphLayout::default(), &settings);
        assert_eq!(out.text, "Alpha omega [keep] unmatched ( open.");
    }

    #[test]
    fn skips_unicode_subscripts_and_geometry_runs() {
        let text = "Water H₂O and x2 end.";
        let layout = ParagraphLayout {
            super_sub_runs: Some(vec![crate::types::LayoutRunFlag {
                start: 15,
                end: 16,
                kind: 1,
            }]),
            ..Default::default()
        };
        let settings = TextFilterSettings {
            skip_superscripts_subscripts: true,
            ..Default::default()
        };
        let out = filter_paragraph_text(text, &layout, &settings);
        assert_eq!(out.text, "Water HO and x end.");
    }

    #[test]
    fn maps_filtered_range_back_to_original() {
        let text = "Alpha (skip) omega.";
        let settings = TextFilterSettings {
            skip_round_brackets: true,
            ..Default::default()
        };
        let filtered = filter_paragraph_text(text, &ParagraphLayout::default(), &settings);
        assert_eq!(filtered.text, "Alpha omega.");
        let start = filtered.text.find("omega").unwrap();
        let range = original_range(&filtered, start, start + 5).unwrap();
        assert_eq!(&text[range.0..range.0 + 5], "omega");
    }

    #[test]
    fn clamps_margins_and_decodes_malformed() {
        let decoded = decode_text_filter(&serde_json::json!({
            "marginTop": 90,
            "marginLeft": -5,
            "skipUrls": true,
            "skipRoundBrackets": "yes"
        }));
        assert_eq!(decoded.margin_top, 45.0);
        assert_eq!(decoded.margin_left, 0.0);
        assert!(decoded.skip_urls);
        assert!(!decoded.skip_round_brackets);
        assert_eq!(
            decode_text_filter(&serde_json::json!("nonsense")),
            TextFilterSettings::default()
        );
    }

    #[test]
    fn handles_astral_utf16_offsets() {
        let text = "Hi 😀 (skip) there.";
        let settings = TextFilterSettings {
            skip_round_brackets: true,
            ..Default::default()
        };
        let out = filter_paragraph_text(text, &ParagraphLayout::default(), &settings);
        assert_eq!(out.text, "Hi 😀 there.");
        assert_eq!(out.runs[0].original_end, 2);
        let filtered_t = out.text.encode_utf16().collect::<Vec<_>>();
        let t_index = filtered_t.iter().position(|&u| u == b't' as u16).unwrap();
        assert_eq!(original_offset_for_filtered(&out, t_index), Some(13));
    }
}
