//! Pure layout transforms over PDF text fragments: line clustering, reading
//! order, running header/footer removal, code/heading heuristics, paragraph
//! assembly, structural classification and chapter/TOC construction.
//!
//! Ports `apps/web/src/lib/extraction.ts` (with UTF-16 offsets, matching JS)
//! and aligns structural classification with `structural_analysis.dart`.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::code_detection::{
    find_inline_code_runs, is_comment_line, is_likely_code_block, is_likely_code_line, line_score,
    CodeLineInfo,
};
use crate::types::{
    LayoutRunFlag, LayoutSpan, Paragraph, ParagraphKind, ParagraphLayout, StoredChapter,
    StructuralCategory, TocEntry,
};
use crate::util::{
    collapse_whitespace, js_trim, js_trim_end, js_trim_start, utf16_len, utf16_to_string,
};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ScriptKind {
    #[default]
    None,
    Sup,
    Sub,
}

fn is_none_script(s: &ScriptKind) -> bool {
    *s == ScriptKind::None
}

/// One word-like fragment in upright page coordinates (origin top-left).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TextFragment {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub left: f64,
    #[serde(default)]
    pub top: f64,
    #[serde(default)]
    pub right: f64,
    #[serde(default)]
    pub bottom: f64,
    #[serde(default)]
    pub font_size: f64,
    #[serde(default)]
    pub vertical: bool,
    #[serde(default)]
    pub mono: bool,
    #[serde(default)]
    pub bold: bool,
    #[serde(default, skip_serializing_if = "is_none_script")]
    pub script: ScriptKind,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LayoutLine {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub left: f64,
    #[serde(default)]
    pub top: f64,
    #[serde(default)]
    pub right: f64,
    #[serde(default)]
    pub bottom: f64,
    #[serde(default)]
    pub height: f64,
    #[serde(default)]
    pub font_size: f64,
    #[serde(default)]
    pub column: u8,
    #[serde(default)]
    pub vertical: bool,
    #[serde(default)]
    pub mono: bool,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub wide_gaps: usize,
    #[serde(default)]
    pub super_sub_runs: Vec<LayoutRunFlag>,
    #[serde(default)]
    pub vertical_runs: Vec<LayoutRunFlag>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedBlock {
    #[serde(default)]
    pub kind: ParagraphKind,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub source_page: i32,
    #[serde(default)]
    pub layout: ParagraphLayout,
    #[serde(default)]
    pub font_size: f64,
    #[serde(default)]
    pub wide_gap_lines: usize,
    #[serde(default)]
    pub line_count: usize,
    #[serde(default)]
    pub column: u8,
    #[serde(default)]
    pub vertical: bool,
    #[serde(default)]
    pub leading_super_sub: bool,
    #[serde(default)]
    pub bounds: [f64; 4],
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct OutlineItem {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub depth: i32,
    #[serde(default)]
    pub page: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct OutlineNode {
    #[serde(default)]
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dest: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<OutlineNode>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct StructureResult {
    pub chapters: Vec<StoredChapter>,
    pub toc: Vec<TocEntry>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PageLayoutStats {
    pub median_font_size: f64,
    pub median_spacing: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LineKind {
    Text,
    Heading,
    Code,
}

#[derive(Clone, Debug)]
struct SequenceLine {
    line: LayoutLine,
    kind: LineKind,
    code_group: Option<Vec<SequenceLine>>,
    join_prev_hyphen: bool,
}

impl SequenceLine {
    fn new(line: LayoutLine, kind: LineKind) -> Self {
        Self {
            line,
            kind,
            code_group: None,
            join_prev_hyphen: false,
        }
    }
}

static LIST_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:\u{2022}|\u{25AA}|\u{25E6}|\u{2023}|\*|-|\u{2013}|[0-9]+[.)])\s+").unwrap()
});
static CAPTION_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:figure|fig\.?|table|chart|graph)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)(?:[^A-Za-z0-9_]|$)").unwrap()
});
static PAGE_NUMBER_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:page\s*)?(?:[0-9]{1,4}|[ivxlcdm]{1,7})\.?$").unwrap());
static FIGURE_CAPTION_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:figure|fig\.?)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)(?:[^A-Za-z0-9_]|$)",
    )
    .unwrap()
});
static TABLE_CAPTION_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^(?:table|chart|graph)\s*(?:[0-9]+(?:\.[0-9]+)?[a-z]?|[ivxlcdm]+)(?:[^A-Za-z0-9_]|$)",
    )
    .unwrap()
});
static FOOTNOTE_MARKER_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:[0-9]{1,2}|[*\u{2020}\u{2021}\u{00A7}])\s+\S").unwrap());
static MATH_SYMBOL_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"[=+\u{2212}\u{00D7}\u{00F7}\u{00B1}\u{2213}\u{2264}\u{2265}\u{2260}\u{2248}\u{2211}\u{220F}\u{222B}\u{221A}\u{221E}\u{2202}\u{2207}\u{03C0}\u{03B1}\u{03B2}\u{03B3}\u{03B4}\u{03BB}\u{03BC}\u{03C3}\u{03C6}\u{03C9}\u{0394}\u{03A9}\u{2192}\u{2190}\u{2194}\u{21D2}^_\\]",
    )
    .unwrap()
});
static PURE_BRACE_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[}\]\)]+[;,)]*$").unwrap());
static CONTINUATION_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_.\[\],()=:+\-*/% ]*$").unwrap());
static ASCII_LETTERS_PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z]").unwrap());

pub fn is_caption_text(text: &str) -> bool {
    CAPTION_PATTERN.is_match(js_trim(text))
}

pub fn normalize_running_text(text: &str) -> String {
    let lowered = text.to_lowercase();
    let mut replaced = String::with_capacity(lowered.len());
    let mut in_digits = false;
    for ch in lowered.chars() {
        if ch.is_ascii_digit() {
            if !in_digits {
                replaced.push('#');
                in_digits = true;
            }
        } else {
            in_digits = false;
            replaced.push(ch);
        }
    }
    collapse_whitespace(&replaced)
}

fn median(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    let mid = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        (sorted[mid - 1] + sorted[mid]) / 2.0
    }
}

/// Normalizes a glyph bounding box height by letter coverage.
pub fn estimated_font_size(text: &str, height: f64, font_size: f64) -> f64 {
    if font_size > 0.0 {
        return font_size;
    }
    if height <= 0.0 {
        return 0.0;
    }
    let mut has_descender = false;
    let mut has_ascender = false;
    for ch in text.chars() {
        if ch.is_ascii_lowercase() {
            if "gjpqy".contains(ch) {
                has_descender = true;
                break;
            }
            if "bdfhklt".contains(ch) {
                has_ascender = true;
            }
        } else if ch.is_ascii_uppercase() || ch.is_ascii_digit() {
            has_ascender = true;
        } else if ",;()[]{}".contains(ch) {
            has_descender = true;
        } else if "!?".contains(ch) {
            has_ascender = true;
        }
    }
    let coverage = if has_descender {
        0.93
    } else if has_ascender {
        0.76
    } else {
        0.54
    };
    height / coverage
}

fn line_estimated_font_size(line: &LayoutLine) -> f64 {
    estimated_font_size(&line.text, line.height, line.font_size)
}

/// Groups fragments into visual lines (horizontal and vertical runs).
pub fn build_lines(
    fragments: &[TextFragment],
    page_width: f64,
    _page_height: f64,
) -> Vec<LayoutLine> {
    let upright: Vec<&TextFragment> = fragments
        .iter()
        .filter(|f| !f.vertical && !js_trim(&f.text).is_empty())
        .collect();
    let vertical: Vec<&TextFragment> = fragments
        .iter()
        .filter(|f| f.vertical && !js_trim(&f.text).is_empty())
        .collect();

    let mut lines: Vec<LayoutLine> = Vec::new();

    struct Cluster<'a> {
        fragments: Vec<&'a TextFragment>,
        min_y: f64,
        max_y: f64,
    }
    let mut clusters: Vec<Cluster> = Vec::new();
    let mut sorted = upright.clone();
    sorted.sort_by(|a, b| {
        let ay = (a.top + a.bottom) / 2.0;
        let by = (b.top + b.bottom) / 2.0;
        if ay != by {
            ay.partial_cmp(&by).unwrap_or(Ordering::Equal)
        } else {
            a.left.partial_cmp(&b.left).unwrap_or(Ordering::Equal)
        }
    });
    for frag in sorted {
        let cy = (frag.top + frag.bottom) / 2.0;
        let height = f64::max(f64::max(frag.bottom - frag.top, frag.font_size * 0.5), 1.0);
        let mut placed = false;
        let start = clusters.len().saturating_sub(4);
        for i in (start..clusters.len()).rev() {
            let cluster = &mut clusters[i];
            let overlap = f64::min(cluster.max_y, frag.bottom) - f64::max(cluster.min_y, frag.top);
            let cluster_height = f64::max(cluster.max_y - cluster.min_y, 1.0);
            if overlap > f64::min(cluster_height, frag.bottom - frag.top) * 0.45
                || (cy - (cluster.min_y + cluster.max_y) / 2.0).abs() < height * 0.42
            {
                cluster.fragments.push(frag);
                cluster.min_y = f64::min(cluster.min_y, frag.top);
                cluster.max_y = f64::max(cluster.max_y, frag.bottom);
                placed = true;
                break;
            }
        }
        if !placed {
            clusters.push(Cluster {
                fragments: vec![frag],
                min_y: frag.top,
                max_y: frag.bottom,
            });
        }
    }

    for cluster in &clusters {
        let mut frags = cluster.fragments.clone();
        frags.sort_by(|a, b| a.left.partial_cmp(&b.left).unwrap_or(Ordering::Equal));
        let mut text_units: Vec<u16> = Vec::new();
        let mut super_sub_runs: Vec<LayoutRunFlag> = Vec::new();
        let mut prev_right: Option<f64> = None;
        let mut prev_font = 0.0f64;
        let mut wide_gaps = 0usize;
        let mut mono_count = 0usize;
        let mut bold_count = 0usize;
        let mut max_font = 0.0f64;
        let line_height = frags
            .iter()
            .map(|f| {
                let diff = f.bottom - f.top;
                if diff == 0.0 || diff.is_nan() {
                    f.font_size
                } else {
                    diff
                }
            })
            .fold(1.0f64, f64::max);
        for frag in &frags {
            let fs = if frag.font_size != 0.0 && !frag.font_size.is_nan() {
                frag.font_size
            } else {
                line_height
            };
            let clean = collapse_whitespace(&frag.text);
            if clean.is_empty() {
                continue;
            }
            max_font = f64::max(max_font, fs);
            if frag.mono {
                mono_count += 1;
            }
            if frag.bold {
                bold_count += 1;
            }
            if let Some(pr) = prev_right {
                let gap = frag.left - pr;
                let threshold = f64::max(0.8, f64::min(fs, prev_font) * 0.14);
                if gap > threshold {
                    if text_units.last() != Some(&0x20) && text_units.last() != Some(&(b'-' as u16))
                    {
                        text_units.push(0x20);
                    }
                    if gap > f64::max(fs, prev_font) * 1.6 {
                        wide_gaps += 1;
                    }
                }
            }
            let start = text_units.len();
            text_units.extend(clean.encode_utf16());
            let end = text_units.len();
            if frag.script == ScriptKind::Sup || frag.script == ScriptKind::Sub {
                super_sub_runs.push(LayoutRunFlag {
                    start,
                    end,
                    kind: if frag.script == ScriptKind::Sup {
                        1
                    } else {
                        -1
                    },
                });
            }
            prev_right = Some(frag.right);
            prev_font = fs;
        }
        let raw_text = utf16_to_string(&text_units);
        let text = js_trim(&raw_text).to_string();
        if text.is_empty() {
            continue;
        }
        let left = frags.iter().map(|f| f.left).fold(f64::INFINITY, f64::min);
        let right = frags
            .iter()
            .map(|f| f.right)
            .fold(f64::NEG_INFINITY, f64::max);
        let top = frags.iter().map(|f| f.top).fold(f64::INFINITY, f64::min);
        let bottom = frags
            .iter()
            .map(|f| f.bottom)
            .fold(f64::NEG_INFINITY, f64::max);
        let frag_count = frags.len();
        lines.push(LayoutLine {
            text,
            left,
            right,
            top,
            bottom,
            height: line_height,
            font_size: if max_font != 0.0 && !max_font.is_nan() {
                max_font
            } else {
                line_height
            },
            column: 0,
            vertical: false,
            mono: mono_count * 2 >= frag_count && frag_count > 0,
            bold: bold_count * 2 >= frag_count && frag_count > 0,
            wide_gaps,
            super_sub_runs,
            vertical_runs: Vec::new(),
        });
    }

    for frag in vertical {
        let text = collapse_whitespace(&frag.text);
        if text.is_empty() {
            continue;
        }
        let height = f64::max(1.0, frag.bottom - frag.top);
        let font_size = if frag.font_size != 0.0 && !frag.font_size.is_nan() {
            frag.font_size
        } else {
            height
        };
        let text_len = utf16_len(&text);
        lines.push(LayoutLine {
            text,
            left: frag.left,
            right: frag.right,
            top: frag.top,
            bottom: frag.bottom,
            height,
            font_size,
            column: 0,
            vertical: true,
            mono: frag.mono,
            bold: frag.bold,
            wide_gaps: 0,
            super_sub_runs: Vec::new(),
            vertical_runs: vec![LayoutRunFlag {
                start: 0,
                end: text_len,
                kind: 1,
            }],
        });
    }

    order_lines_by_columns(lines, page_width)
}

/// Orders lines in reading order, detecting a two-column page layout.
pub fn order_lines_by_columns(lines: Vec<LayoutLine>, page_width: f64) -> Vec<LayoutLine> {
    let mut mapped: Vec<LayoutLine> = lines
        .into_iter()
        .map(|mut line| {
            line.column = 0;
            line
        })
        .collect();
    if page_width <= 0.0 || mapped.len() < 4 {
        mapped.sort_by(|a, b| {
            if a.top != b.top {
                a.top.partial_cmp(&b.top).unwrap_or(Ordering::Equal)
            } else {
                a.left.partial_cmp(&b.left).unwrap_or(Ordering::Equal)
            }
        });
        return mapped;
    }
    let upright: Vec<&LayoutLine> = mapped.iter().filter(|l| !l.vertical).collect();
    let left_count = upright
        .iter()
        .filter(|l| l.right <= page_width * 0.55)
        .count();
    let right_count = upright
        .iter()
        .filter(|l| l.left >= page_width * 0.45)
        .count();
    let threshold = (upright.len() as f64 * 0.5).floor() as usize;
    let has_two_columns =
        left_count >= 2 && right_count >= 2 && left_count + right_count >= threshold.max(4);

    let sort_reading = |lines: &mut Vec<LayoutLine>| {
        lines.sort_by(|a, b| {
            if a.vertical != b.vertical {
                return a.vertical.cmp(&b.vertical);
            }
            if a.top != b.top {
                a.top.partial_cmp(&b.top).unwrap_or(Ordering::Equal)
            } else {
                a.left.partial_cmp(&b.left).unwrap_or(Ordering::Equal)
            }
        });
    };

    if !has_two_columns {
        sort_reading(&mut mapped);
        return mapped;
    }

    let mut sorted = mapped;
    sort_reading(&mut sorted);
    let is_full = |line: &LayoutLine| {
        line.vertical || (line.left < page_width * 0.36 && line.right > page_width * 0.64)
    };

    let mut result: Vec<LayoutLine> = Vec::with_capacity(sorted.len());
    let mut band_left: Vec<LayoutLine> = Vec::new();
    let mut band_right: Vec<LayoutLine> = Vec::new();
    let flush_band = |band_left: &mut Vec<LayoutLine>,
                      band_right: &mut Vec<LayoutLine>,
                      result: &mut Vec<LayoutLine>| {
        let sort_band = |band: &mut Vec<LayoutLine>| {
            band.sort_by(|a, b| {
                if a.top != b.top {
                    a.top.partial_cmp(&b.top).unwrap_or(Ordering::Equal)
                } else {
                    a.left.partial_cmp(&b.left).unwrap_or(Ordering::Equal)
                }
            });
        };
        sort_band(band_left);
        sort_band(band_right);
        for mut line in band_left.drain(..) {
            line.column = 0;
            result.push(line);
        }
        for mut line in band_right.drain(..) {
            line.column = 1;
            result.push(line);
        }
    };

    for mut line in sorted {
        if is_full(&line) {
            flush_band(&mut band_left, &mut band_right, &mut result);
            line.column = 0;
            result.push(line);
        } else if line.left >= page_width * 0.45 {
            band_right.push(line);
        } else {
            band_left.push(line);
        }
    }
    flush_band(&mut band_left, &mut band_right, &mut result);
    result
}

fn in_band(line: &LayoutLine, height: f64) -> bool {
    height > 0.0 && (line.bottom <= height * 0.1 || line.top >= height * 0.9)
}

fn in_extreme(line: &LayoutLine, height: f64) -> bool {
    height > 0.0 && (line.top <= height * 0.08 || line.bottom >= height * 0.92)
}

/// Removes running headers/footers and standalone page numbers.
pub fn remove_running_headers_footers(
    lines_by_page: &BTreeMap<i32, Vec<LayoutLine>>,
    page_heights: &HashMap<i32, f64>,
    page_count: usize,
) -> BTreeMap<i32, Vec<LayoutLine>> {
    let mut counts: HashMap<String, HashSet<i32>> = HashMap::new();
    for (page_number, lines) in lines_by_page {
        let height = *page_heights.get(page_number).unwrap_or(&0.0);
        for line in lines {
            if !in_band(line, height) {
                continue;
            }
            let key = normalize_running_text(&line.text);
            if key.is_empty() {
                continue;
            }
            counts.entry(key).or_default().insert(*page_number);
        }
    }
    let threshold = (page_count as f64 * 0.6).ceil() as usize;
    let mut repeated: HashSet<String> = HashSet::new();
    if page_count >= 5 {
        for (key, pages) in &counts {
            if pages.len() >= threshold {
                repeated.insert(key.clone());
            }
        }
    }
    let mut result = BTreeMap::new();
    for (page_number, lines) in lines_by_page {
        let height = *page_heights.get(page_number).unwrap_or(&0.0);
        let filtered: Vec<LayoutLine> = lines
            .iter()
            .filter(|line| {
                let trimmed = js_trim(&line.text);
                if in_extreme(line, height)
                    && utf16_len(trimmed) <= 24
                    && PAGE_NUMBER_PATTERN.is_match(trimmed)
                {
                    return false;
                }
                if !in_band(line, height) {
                    return true;
                }
                !repeated.contains(&normalize_running_text(trimmed))
            })
            .cloned()
            .collect();
        result.insert(*page_number, filtered);
    }
    result
}

pub fn is_heading_line(line: &LayoutLine, median_font_size: f64) -> bool {
    if median_font_size <= 0.0 {
        return false;
    }
    let trimmed = js_trim(&line.text);
    if trimmed.is_empty() || utf16_len(trimmed) > 120 {
        return false;
    }
    if trimmed.ends_with('.') {
        return false;
    }
    if line.vertical {
        return false;
    }
    let size = line_estimated_font_size(line);
    size >= 1.22 * median_font_size
}

fn ends_sentence(text: &str) -> bool {
    let mut t = js_trim_end(text);
    const CLOSERS: &str = "\"\u{201D}\u{2019}')»";
    while !t.is_empty() {
        let last = t.chars().last().unwrap();
        if !CLOSERS.contains(last) {
            break;
        }
        let cut = t.len() - last.len_utf8();
        t = js_trim_end(&t[..cut]);
    }
    if t.is_empty() {
        return false;
    }
    matches!(t.chars().last().unwrap(), '.' | '!' | '?' | '…')
}

fn starts_uppercase(text: &str) -> bool {
    for ch in js_trim_start(text).chars() {
        let lower: String = ch.to_lowercase().collect();
        let upper: String = ch.to_uppercase().collect();
        if lower == upper {
            continue;
        }
        return upper == ch.to_string();
    }
    false
}

fn body_kind(text: &str) -> ParagraphKind {
    let trimmed = js_trim_start(text);
    if LIST_PATTERN.is_match(trimmed) {
        return ParagraphKind::ListItem;
    }
    let first = trimmed.chars().next().unwrap_or('\0');
    if "\"\u{201C}\u{2018}«".contains(first) {
        return ParagraphKind::Quote;
    }
    ParagraphKind::Body
}

fn is_indented_line(line: &LayoutLine, min_left_by_column: &HashMap<u8, f64>) -> bool {
    let base = *min_left_by_column.get(&line.column).unwrap_or(&line.left);
    let threshold = f64::max(5.0, f64::max(line.height, 5.0) * 0.55);
    line.left - base > threshold
}

fn is_code_group_member(
    line: &LayoutLine,
    column: u8,
    has_non_comment: bool,
    median_font_size: f64,
    min_left_by_column: &HashMap<u8, f64>,
) -> bool {
    if line.column != column {
        return false;
    }
    let text = js_trim(&line.text);
    if text.is_empty() {
        return false;
    }
    if is_heading_line(line, median_font_size) {
        return false;
    }
    if line.mono {
        return true;
    }
    let indented = is_indented_line(line, min_left_by_column);
    if is_likely_code_line(text, indented) {
        return true;
    }
    if is_comment_line(text) {
        return true;
    }
    if has_non_comment {
        if PURE_BRACE_LINE_RE.is_match(text) {
            return true;
        }
        let score = line_score(text, true);
        let continuation = CONTINUATION_LINE_RE.is_match(text);
        if score >= 1.5
            && continuation
            && !text.ends_with('.')
            && !text.ends_with('!')
            && !text.ends_with('?')
        {
            return true;
        }
    }
    false
}

struct ParaState {
    lines: Vec<SequenceLine>,
    column: u8,
    vertical: bool,
    mono: bool,
}

fn flush_paragraph(
    current: &mut Option<ParaState>,
    blocks: &mut Vec<ExtractedBlock>,
    page_number: i32,
    page_width: f64,
    page_height: f64,
) {
    let Some(state) = current.take() else {
        return;
    };
    let group = state.lines;
    if group.is_empty() {
        return;
    }
    let first = &group[0];
    let mut text = String::new();
    let mut spans: Vec<LayoutSpan> = Vec::new();
    let mut super_sub_runs: Vec<LayoutRunFlag> = Vec::new();
    let mut vertical_runs: Vec<LayoutRunFlag> = Vec::new();
    let mut font_sum = 0.0f64;
    let mut wide_gap_lines = 0usize;
    let mut all_vertical = true;

    for line in &group {
        let trimmed = js_trim(&line.line.text);
        let trimmed_len = utf16_len(trimmed);
        let start = if line.join_prev_hyphen
            && text.ends_with('-')
            && trimmed
                .chars()
                .next()
                .map(|c| c.is_ascii_lowercase())
                .unwrap_or(false)
        {
            // De-hyphenate words broken across lines (Dart behavior; the web
            // port currently duplicates the continuation line).
            text.pop();
            let cut_len = utf16_len(&text);
            if let Some(last_span) = spans.last_mut() {
                last_span.end = last_span.end.min(cut_len);
            }
            for run in super_sub_runs.iter_mut().chain(vertical_runs.iter_mut()) {
                if run.start > cut_len {
                    run.start = cut_len;
                }
                if run.end > cut_len {
                    run.end = cut_len;
                }
            }
            super_sub_runs.retain(|r| r.end > r.start);
            vertical_runs.retain(|r| r.end > r.start);
            cut_len
        } else {
            if !text.is_empty() {
                text.push(' ');
            }
            utf16_len(&text)
        };
        text.push_str(trimmed);
        let end = utf16_len(&text);
        spans.push(LayoutSpan {
            start,
            end,
            left: line.line.left / page_width,
            top: line.line.top / page_height,
            right: line.line.right / page_width,
            bottom: line.line.bottom / page_height,
        });
        for run in &line.line.super_sub_runs {
            let s = run.start.min(trimmed_len);
            let e = run.end.min(trimmed_len);
            if e > s {
                super_sub_runs.push(LayoutRunFlag {
                    start: start + s,
                    end: start + e,
                    kind: run.kind,
                });
            }
        }
        for run in &line.line.vertical_runs {
            let s = run.start.min(trimmed_len);
            let e = run.end.min(trimmed_len);
            if e > s {
                vertical_runs.push(LayoutRunFlag {
                    start: start + s,
                    end: start + e,
                    kind: run.kind,
                });
            }
        }
        font_sum += line.line.font_size;
        if line.line.wide_gaps > 0 {
            wide_gap_lines += 1;
        }
        all_vertical = all_vertical && line.line.vertical;
    }
    let clean = js_trim(&text);
    if !clean.is_empty() {
        let left = group
            .iter()
            .map(|l| l.line.left)
            .fold(f64::INFINITY, f64::min);
        let right = group
            .iter()
            .map(|l| l.line.right)
            .fold(f64::NEG_INFINITY, f64::max);
        let top = group
            .iter()
            .map(|l| l.line.top)
            .fold(f64::INFINITY, f64::min);
        let bottom = group
            .iter()
            .map(|l| l.line.bottom)
            .fold(f64::NEG_INFINITY, f64::max);
        let kind = if all_vertical {
            ParagraphKind::Body
        } else {
            body_kind(clean)
        };
        let bounds = [
            left / page_width,
            top / page_height,
            right / page_width,
            bottom / page_height,
        ];
        let inline_runs: Vec<LayoutRunFlag> = if kind == ParagraphKind::Code || all_vertical {
            Vec::new()
        } else {
            find_inline_code_runs(clean)
                .into_iter()
                .map(|r| LayoutRunFlag {
                    start: r.start,
                    end: r.end,
                    kind: 1,
                })
                .collect()
        };
        let group_len = group.len() as f64;
        let font_size = if !group.is_empty() {
            font_sum / group_len
        } else {
            0.0
        };
        let vertical_block = all_vertical && !vertical_runs.is_empty();
        let layout = ParagraphLayout {
            bounds: Some(bounds),
            spans,
            super_sub_runs: if super_sub_runs.is_empty() {
                None
            } else {
                Some(super_sub_runs)
            },
            vertical_runs: if vertical_runs.is_empty() {
                None
            } else {
                Some(vertical_runs)
            },
            inline_code_runs: if inline_runs.is_empty() {
                None
            } else {
                Some(inline_runs)
            },
            structural: None,
            font_size,
            wide_gap_lines,
            line_count: group.len(),
            vertical: vertical_block,
        };
        blocks.push(ExtractedBlock {
            kind,
            text: clean.to_string(),
            source_page: page_number,
            layout,
            font_size,
            wide_gap_lines,
            line_count: group.len(),
            column: first.line.column,
            vertical: vertical_block,
            leading_super_sub: first.line.super_sub_runs.iter().any(|r| r.start == 0),
            bounds,
        });
    }
}

fn build_paragraphs_from_lines(
    lines: Vec<SequenceLine>,
    page_number: i32,
    page_width: f64,
    page_height: f64,
    median_spacing: f64,
) -> Vec<ExtractedBlock> {
    let mut blocks: Vec<ExtractedBlock> = Vec::new();
    let mut current: Option<ParaState> = None;

    for line_seq in lines {
        let line = line_seq.line.clone();
        if line_seq.kind == LineKind::Heading || line_seq.kind == LineKind::Code {
            flush_paragraph(
                &mut current,
                &mut blocks,
                page_number,
                page_width,
                page_height,
            );
            continue;
        }
        if current.is_none() {
            let mut seq = line_seq;
            seq.join_prev_hyphen = false;
            current = Some(ParaState {
                column: line.column,
                vertical: line.vertical,
                mono: line.mono,
                lines: vec![seq],
            });
            continue;
        }
        let mut join_hyphen = false;
        let break_paragraph;
        {
            let prev = &current.as_ref().unwrap().lines[current.as_ref().unwrap().lines.len() - 1];
            let column_width = {
                let cw = if line.column == 0 {
                    page_width * 0.55
                } else {
                    page_width * 0.45
                };
                if cw == 0.0 {
                    page_width
                } else {
                    cw
                }
            };
            let gap = line.top - prev.line.top;
            let prev_short = prev.line.right - prev.line.left < f64::max(column_width * 0.72, 80.0)
                && prev.line.right
                    < (if line.column == 0 {
                        page_width * 0.5
                    } else {
                        page_width * 0.94
                    }) - prev.line.font_size * 0.5;
            let bullet_start = LIST_PATTERN.is_match(js_trim(&line.text));
            let breaks = line.column != current.as_ref().unwrap().column
                || line.vertical != current.as_ref().unwrap().vertical
                || line.mono != current.as_ref().unwrap().mono
                || bullet_start
                || LIST_PATTERN.is_match(js_trim(&prev.line.text))
                || (median_spacing > 0.0 && gap > median_spacing * 1.38)
                || (ends_sentence(&prev.line.text)
                    && (prev_short || gap > prev.line.font_size * 1.4)
                    && starts_uppercase(&line.text));
            break_paragraph = breaks;
            if !breaks {
                let prev_text = prev.line.text.as_str();
                let ends_hyphen = prev_text
                    .char_indices()
                    .next_back()
                    .map(|(idx, ch)| {
                        ch == '-' && idx > 0 && prev_text.as_bytes()[idx - 1].is_ascii_alphabetic()
                    })
                    .unwrap_or(false);
                let starts_lower = ASCII_LETTERS_PREFIX.is_match(js_trim(&line.text));
                join_hyphen = ends_hyphen && starts_lower;
            }
        }
        if break_paragraph {
            flush_paragraph(
                &mut current,
                &mut blocks,
                page_number,
                page_width,
                page_height,
            );
            let mut seq = line_seq;
            seq.join_prev_hyphen = false;
            current = Some(ParaState {
                column: line.column,
                vertical: line.vertical,
                mono: line.mono,
                lines: vec![seq],
            });
        } else {
            let mut seq = line_seq;
            seq.join_prev_hyphen = join_hyphen;
            current.as_mut().unwrap().lines.push(seq);
        }
    }
    flush_paragraph(
        &mut current,
        &mut blocks,
        page_number,
        page_width,
        page_height,
    );
    blocks
}

fn build_code_block(
    group: &[SequenceLine],
    page_number: i32,
    page_width: f64,
    page_height: f64,
) -> ExtractedBlock {
    let first = &group[0].line;
    let reference_left = first.left;
    let font_sum: f64 = group.iter().map(|l| l.line.font_size).sum();
    let mut font_size = font_sum / (group.len().max(1) as f64);
    if font_size == 0.0 || font_size.is_nan() {
        font_size = first.height / 0.8;
    }
    let indent_threshold = f64::max(4.0, font_size * 0.5);
    let mut min_positive_delta = f64::INFINITY;
    for line in group {
        let delta = line.line.left - reference_left;
        if delta > indent_threshold && delta < min_positive_delta {
            min_positive_delta = delta;
        }
    }
    let mut text = String::new();
    let mut spans: Vec<LayoutSpan> = Vec::new();
    let mut block_left = f64::INFINITY;
    let mut block_right = 0.0f64;
    let mut block_top = f64::INFINITY;
    let mut block_bottom = 0.0f64;
    for line in group {
        let trimmed = js_trim(&line.line.text);
        if trimmed.is_empty() {
            continue;
        }
        if !text.is_empty() {
            text.push('\n');
        }
        let line_start = utf16_len(&text);
        let delta = line.line.left - reference_left;
        let mut indent_spaces = 0usize;
        if delta > indent_threshold && min_positive_delta.is_finite() {
            let level = ((delta / min_positive_delta).round() as i64).clamp(1, 10) as usize;
            indent_spaces = level * 4;
        }
        for _ in 0..indent_spaces {
            text.push(' ');
        }
        text.push_str(trimmed);
        let line_end = utf16_len(&text);
        spans.push(LayoutSpan {
            start: line_start,
            end: line_end,
            left: line.line.left / page_width,
            top: line.line.top / page_height,
            right: line.line.right / page_width,
            bottom: line.line.bottom / page_height,
        });
        block_left = f64::min(block_left, line.line.left);
        block_right = f64::max(block_right, line.line.right);
        block_top = f64::min(block_top, line.line.top);
        block_bottom = f64::max(block_bottom, line.line.bottom);
    }
    let bounds = [
        block_left / page_width,
        block_top / page_height,
        block_right / page_width,
        block_bottom / page_height,
    ];
    let layout = ParagraphLayout {
        bounds: Some(bounds),
        spans,
        super_sub_runs: None,
        vertical_runs: None,
        inline_code_runs: None,
        structural: None,
        font_size,
        wide_gap_lines: 0,
        line_count: group.len(),
        vertical: false,
    };
    ExtractedBlock {
        kind: ParagraphKind::Code,
        text,
        source_page: page_number,
        layout,
        font_size,
        wide_gap_lines: 0,
        line_count: group.len(),
        column: first.column,
        vertical: false,
        leading_super_sub: false,
        bounds,
    }
}

fn build_heading_block(
    line: &LayoutLine,
    page_number: i32,
    page_width: f64,
    page_height: f64,
) -> ExtractedBlock {
    let text = js_trim(&line.text).to_string();
    let bounds = [
        line.left / page_width,
        line.top / page_height,
        line.right / page_width,
        line.bottom / page_height,
    ];
    let text_len = utf16_len(&text);
    let layout = ParagraphLayout {
        bounds: Some(bounds),
        spans: vec![LayoutSpan {
            start: 0,
            end: text_len,
            left: bounds[0],
            top: bounds[1],
            right: bounds[2],
            bottom: bounds[3],
        }],
        super_sub_runs: Some(line.super_sub_runs.clone()),
        vertical_runs: Some(line.vertical_runs.clone()),
        inline_code_runs: None,
        structural: None,
        font_size: line.font_size,
        wide_gap_lines: line.wide_gaps,
        line_count: 1,
        vertical: false,
    };
    ExtractedBlock {
        kind: ParagraphKind::Heading,
        text,
        source_page: page_number,
        layout,
        font_size: line.font_size,
        wide_gap_lines: line.wide_gaps,
        line_count: 1,
        column: line.column,
        vertical: false,
        leading_super_sub: line.super_sub_runs.iter().any(|run| run.start == 0),
        bounds,
    }
}

pub fn layout_page_blocks(
    lines: &[LayoutLine],
    page_number: i32,
    page_width: f64,
    page_height: f64,
    stats: PageLayoutStats,
) -> Vec<ExtractedBlock> {
    if lines.is_empty() {
        return Vec::new();
    }
    let mut min_left_by_column: HashMap<u8, f64> = HashMap::new();
    for line in lines {
        if js_trim(&line.text).is_empty() {
            continue;
        }
        let entry = min_left_by_column.entry(line.column);
        match entry {
            std::collections::hash_map::Entry::Vacant(v) => {
                v.insert(line.left);
            }
            std::collections::hash_map::Entry::Occupied(mut o) => {
                if line.left < *o.get() {
                    *o.get_mut() = line.left;
                }
            }
        }
    }

    let mut sequence: Vec<SequenceLine> = Vec::new();
    let mut i = 0usize;
    while i < lines.len() {
        let line = &lines[i];
        if is_heading_line(line, stats.median_font_size) {
            sequence.push(SequenceLine::new(line.clone(), LineKind::Heading));
            i += 1;
            continue;
        }
        let indented = is_indented_line(line, &min_left_by_column);
        let code_candidate = line.mono
            || is_likely_code_line(js_trim(&line.text), indented)
            || is_comment_line(js_trim(&line.text));
        if code_candidate {
            let mut group: Vec<SequenceLine> = Vec::new();
            let mut has_non_comment = !is_comment_line(js_trim(&line.text)) && line.mono;
            let mut cursor = i;
            while cursor < lines.len() {
                let candidate = &lines[cursor];
                if !is_code_group_member(
                    candidate,
                    line.column,
                    has_non_comment,
                    stats.median_font_size,
                    &min_left_by_column,
                ) {
                    break;
                }
                group.push(SequenceLine::new(candidate.clone(), LineKind::Code));
                if !is_comment_line(js_trim(&candidate.text)) {
                    has_non_comment = true;
                }
                cursor += 1;
            }
            let block_info: Vec<CodeLineInfo> = group
                .iter()
                .map(|g| CodeLineInfo {
                    text: g.line.text.clone(),
                    indented: Some(is_indented_line(&g.line, &min_left_by_column)),
                })
                .collect();
            let mono_group = group.iter().all(|g| g.line.mono);
            if !group.is_empty() && (mono_group || is_likely_code_block(&block_info)) {
                let mut first_seq = group[0].clone();
                first_seq.kind = LineKind::Code;
                first_seq.code_group = Some(group);
                sequence.push(first_seq);
                i = cursor;
                continue;
            }
        }
        sequence.push(SequenceLine::new(line.clone(), LineKind::Text));
        i += 1;
    }

    let mut blocks: Vec<ExtractedBlock> = Vec::new();
    let mut pending_text: Vec<SequenceLine> = Vec::new();
    let flush_text = |pending_text: &mut Vec<SequenceLine>, blocks: &mut Vec<ExtractedBlock>| {
        if pending_text.is_empty() {
            return;
        }
        let pending = std::mem::take(pending_text);
        let mut produced = build_paragraphs_from_lines(
            pending,
            page_number,
            page_width,
            page_height,
            stats.median_spacing,
        );
        blocks.append(&mut produced);
    };
    for line in sequence {
        match line.kind {
            LineKind::Code => {
                flush_text(&mut pending_text, &mut blocks);
                let mut line = line;
                let group = line.code_group.take().unwrap_or_else(|| vec![line.clone()]);
                blocks.push(build_code_block(
                    &group,
                    page_number,
                    page_width,
                    page_height,
                ));
            }
            LineKind::Heading => {
                flush_text(&mut pending_text, &mut blocks);
                blocks.push(build_heading_block(
                    &line.line,
                    page_number,
                    page_width,
                    page_height,
                ));
            }
            LineKind::Text => pending_text.push(line),
        }
    }
    flush_text(&mut pending_text, &mut blocks);
    blocks
}

pub fn layout_page(
    raw_lines: &[LayoutLine],
    page_number: i32,
    page_width: f64,
    page_height: f64,
    stats: PageLayoutStats,
) -> Vec<ExtractedBlock> {
    layout_page_blocks(raw_lines, page_number, page_width, page_height, stats)
}

/// Computes median font size and line spacing for a whole document.
pub fn compute_layout_stats(lines_by_page: &BTreeMap<i32, Vec<LayoutLine>>) -> PageLayoutStats {
    let mut font_sizes: Vec<f64> = Vec::new();
    let mut spacings: Vec<f64> = Vec::new();
    for lines in lines_by_page.values() {
        for line in lines {
            let size = line_estimated_font_size(line);
            if size > 0.0 {
                font_sizes.push(size);
            }
        }
        for i in 1..lines.len() {
            let prev = &lines[i - 1];
            let next = &lines[i];
            if prev.column != next.column {
                continue;
            }
            let delta = next.top - prev.top;
            if delta > 0.0 {
                spacings.push(delta);
            }
        }
    }
    PageLayoutStats {
        median_font_size: median(&font_sizes),
        median_spacing: if spacings.is_empty() {
            0.0
        } else {
            median(&spacings)
        },
    }
}

// ---- Structural classification -------------------------------------------

fn numeric_ratio(text: &str) -> f64 {
    let tokens: Vec<&str> = text.split_whitespace().filter(|t| !t.is_empty()).collect();
    if tokens.is_empty() {
        return 0.0;
    }
    let mut numeric = 0usize;
    for token in &tokens {
        let cleaned: String = token
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || "%.,+-".contains(*c))
            .collect();
        if !cleaned.is_empty() && cleaned.chars().any(|c| c.is_ascii_digit()) {
            numeric += 1;
        }
    }
    numeric as f64 / tokens.len() as f64
}

fn looks_like_math(text: &str) -> bool {
    let trimmed = js_trim(text);
    if trimmed.is_empty() || utf16_len(trimmed) > 260 {
        return false;
    }
    let non_space: String = trimmed
        .chars()
        .filter(|c| !crate::util::js_is_whitespace(*c))
        .collect();
    if non_space.is_empty() {
        return false;
    }
    let matches = MATH_SYMBOL_PATTERN.find_iter(&non_space).count();
    if matches < 2 {
        return false;
    }
    let non_space_len = utf16_len(&non_space);
    let ratio = matches as f64 / non_space_len as f64;
    if ratio < 0.12 {
        return false;
    }
    let letters = non_space
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .count();
    let digit_and_symbols = non_space_len - letters;
    digit_and_symbols as f64 >= letters as f64 * 0.5 || ratio >= 0.25
}

/// Deterministic structural classifier ported from `classifyStructural`.
pub fn classify_structural(
    blocks: &[ExtractedBlock],
    page_count: usize,
) -> Vec<Vec<StructuralCategory>> {
    classify_structural_with_figures(blocks, page_count, &HashMap::new())
}

/// Structural classifier with optional figure rectangles per page (Dart
/// `StructuralClassifier.classify` figure-region pass).
pub fn classify_structural_with_figures(
    blocks: &[ExtractedBlock],
    page_count: usize,
    figure_rects_by_page: &HashMap<i32, Vec<[f64; 4]>>,
) -> Vec<Vec<StructuralCategory>> {
    if blocks.is_empty() {
        return Vec::new();
    }
    let distinct_pages: HashSet<i32> = blocks.iter().map(|b| b.source_page).collect();
    let page_count = if distinct_pages.is_empty() {
        page_count
    } else {
        distinct_pages.len()
    };
    let body_fonts: Vec<f64> = blocks
        .iter()
        .filter(|b| b.kind == ParagraphKind::Body && b.font_size > 0.0)
        .map(|b| b.font_size)
        .collect();
    let median_body_font = median(&body_fonts);
    let mut repeated_pages: HashMap<String, HashSet<i32>> = HashMap::new();
    for block in blocks {
        let in_band = block.bounds[1] <= 0.14 || block.bounds[3] >= 0.86;
        if !in_band {
            continue;
        }
        let key = normalize_running_text(&block.text);
        if key.is_empty() {
            continue;
        }
        repeated_pages
            .entry(key)
            .or_default()
            .insert(block.source_page);
    }
    let repeated_threshold = usize::max(2, (page_count as f64 * 0.5).ceil() as usize);
    let repeated: HashSet<String> = repeated_pages
        .into_iter()
        .filter(|(_, pages)| pages.len() >= repeated_threshold)
        .map(|(key, _)| key)
        .collect();

    let mut page_block_indices: HashMap<i32, Vec<usize>> = HashMap::new();
    for (index, block) in blocks.iter().enumerate() {
        page_block_indices
            .entry(block.source_page)
            .or_default()
            .push(index);
    }

    blocks
        .iter()
        .enumerate()
        .map(|(index, block)| {
            let mut categories: Vec<StructuralCategory> = Vec::new();
            let trimmed = js_trim(&block.text);
            if trimmed.is_empty() {
                return categories;
            }
            let [left, top, right, bottom] = block.bounds;
            let in_header_band = top <= 0.13;
            let in_footer_band = bottom >= 0.87;
            let in_extreme_band = top <= 0.08 || bottom >= 0.92;
            let short_text = utf16_len(trimmed) <= 120;
            let normalized = normalize_running_text(trimmed);
            let page_number = short_text && PAGE_NUMBER_PATTERN.is_match(trimmed);
            let repeated_line =
                short_text && (in_header_band || in_footer_band) && repeated.contains(&normalized);
            let small_font = median_body_font > 0.0
                && block.font_size > 0.0
                && block.font_size <= 0.82 * median_body_font;
            let header_footer = (in_header_band || in_footer_band)
                && (page_number || repeated_line || small_font)
                && !(block.kind == ParagraphKind::Heading
                    && !repeated_line
                    && !page_number
                    && !small_font);
            let footnote = bottom >= 0.78
                && short_text
                && (block.leading_super_sub
                    || ((small_font || in_extreme_band)
                        && FOOTNOTE_MARKER_PATTERN.is_match(trimmed)));
            if header_footer || footnote {
                categories.push(StructuralCategory::HeaderFooterFootnote);
            }

            let figure_caption = FIGURE_CAPTION_PATTERN.is_match(trimmed);
            let table_caption = TABLE_CAPTION_PATTERN.is_match(trimmed);
            if figure_caption {
                categories.push(StructuralCategory::FigureCaption);
            }
            if table_caption {
                categories.push(StructuralCategory::TableChartGraphCaption);
            }

            // Dart classifier: text blocks inside detected figure regions.
            if let Some(rects) = figure_rects_by_page.get(&block.source_page) {
                let block_w = f64::max(0.0, right - left);
                let block_h = f64::max(0.0, bottom - top);
                let block_area = block_w * block_h;
                if block_area > 0.0 && !figure_caption && !table_caption {
                    for rect in rects {
                        let rect_w = f64::max(0.0, rect[2] - rect[0]);
                        let rect_h = f64::max(0.0, rect[3] - rect[1]);
                        if rect_w * rect_h <= 0.0 {
                            continue;
                        }
                        let w = f64::min(right, rect[2]) - f64::max(left, rect[0]);
                        let h = f64::min(bottom, rect[3]) - f64::max(top, rect[1]);
                        let overlap = if w <= 0.0 || h <= 0.0 { 0.0 } else { w * h };
                        if overlap >= block_area * 0.6 {
                            categories.push(StructuralCategory::FigureImage);
                            break;
                        }
                    }
                }
            }

            let numeric = numeric_ratio(trimmed);
            let mut table_like = block.kind == ParagraphKind::Body
                && block.line_count >= 2
                && (block.wide_gap_lines >= 2
                    || (block.wide_gap_lines >= 1 && numeric >= 0.35)
                    || (block.line_count >= 3 && numeric >= 0.55 && block.wide_gap_lines >= 1));
            if !table_like && block.kind == ParagraphKind::Body && block.line_count >= 2 {
                if let Some(siblings) = page_block_indices.get(&block.source_page) {
                    for other_index in siblings {
                        if *other_index == index {
                            continue;
                        }
                        let other = &blocks[*other_index];
                        if !TABLE_CAPTION_PATTERN.is_match(js_trim(&other.text)) {
                            continue;
                        }
                        let vertical_gap = if other.bounds[1] >= bottom {
                            other.bounds[1] - bottom
                        } else {
                            top - other.bounds[3]
                        };
                        if (-0.01..=0.08).contains(&vertical_gap)
                            && (block.wide_gap_lines >= 1 || numeric >= 0.3)
                        {
                            table_like = true;
                            break;
                        }
                    }
                }
            }
            if table_like && !table_caption && !header_footer {
                categories.push(StructuralCategory::TableChartGraph);
            }
            if block.kind == ParagraphKind::Body && looks_like_math(trimmed) {
                categories.push(StructuralCategory::MathFormula);
            }
            categories
        })
        .collect()
}

// ---- Chapters and contents tree ------------------------------------------

struct WithId<'a> {
    block: &'a ExtractedBlock,
    id: String,
    order_index: usize,
}

fn make_chapter(
    title: &str,
    start_page: i32,
    items: &[&WithId<'_>],
    chapter_id: &str,
    order_index: usize,
    document_id: &str,
) -> StoredChapter {
    let paragraphs: Vec<Paragraph> = items
        .iter()
        .map(|entry| Paragraph {
            id: entry.id.clone(),
            document_id: document_id.to_string(),
            chapter_id: chapter_id.to_string(),
            order_index: entry.order_index as i64,
            kind: entry.block.kind,
            text: entry.block.text.clone(),
            source_page: entry.block.source_page,
            layout: Some(entry.block.layout.clone()),
        })
        .collect();
    StoredChapter {
        id: chapter_id.to_string(),
        document_id: document_id.to_string(),
        title: title.to_string(),
        order_index: order_index as i64,
        start_page,
        paragraphs,
    }
}

fn normalize_title(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        .collect()
}

pub fn build_structure(
    blocks: &[ExtractedBlock],
    outline: &[OutlineItem],
    document_id: &str,
) -> StructureResult {
    let with_ids: Vec<WithId> = blocks
        .iter()
        .enumerate()
        .map(|(index, block)| WithId {
            block,
            id: format!("{document_id}-p{index}"),
            order_index: index,
        })
        .collect();
    let mut toc: Vec<TocEntry> = Vec::new();
    let mut chapters: Vec<StoredChapter> = Vec::new();

    if with_ids.is_empty() {
        chapters.push(StoredChapter {
            id: format!("{document_id}-c0"),
            document_id: document_id.to_string(),
            title: "Document".to_string(),
            order_index: 0,
            start_page: 1,
            paragraphs: Vec::new(),
        });
        toc.push(TocEntry {
            id: format!("{document_id}-t0"),
            parent_id: None,
            title: "Document".to_string(),
            depth: 0,
            order_index: 0,
            target_chapter_id: format!("{document_id}-c0"),
            target_paragraph_id: String::new(),
        });
        return StructureResult { chapters, toc };
    }

    let cleaned_outline: Vec<OutlineItem> = outline
        .iter()
        .filter(|item| !js_trim(&item.title).is_empty() && item.page > 0)
        .map(|item| OutlineItem {
            title: js_trim(&item.title).to_string(),
            depth: item.depth,
            page: item.page,
        })
        .collect();
    let first_page = with_ids[0].block.source_page;

    if !cleaned_outline.is_empty() {
        let mut chapter_level = 0i32;
        let mut depth_counts: BTreeMap<i32, usize> = BTreeMap::new();
        for item in &cleaned_outline {
            *depth_counts.entry(item.depth).or_insert(0) += 1;
        }
        if depth_counts.get(&0).copied().unwrap_or(0) < 2 {
            if let Some((depth, _)) = depth_counts.iter().find(|(_, count)| **count >= 2) {
                chapter_level = *depth;
            }
        }
        let mut chapter_entries: Vec<&OutlineItem> = cleaned_outline
            .iter()
            .filter(|item| item.depth == chapter_level)
            .collect();
        chapter_entries.sort_by_key(|item| item.page);
        let mut starts: Vec<(String, i32)> = Vec::new();
        let mut seen_pages: HashSet<i32> = HashSet::new();
        for entry in chapter_entries {
            if seen_pages.contains(&entry.page) {
                continue;
            }
            seen_pages.insert(entry.page);
            starts.push((entry.title.clone(), entry.page));
        }
        if starts.is_empty() {
            starts.push(("Document".to_string(), first_page));
        }
        if starts[0].1 > first_page {
            let front_blocks: Vec<&WithId> = with_ids
                .iter()
                .filter(|b| b.block.source_page < starts[0].1)
                .collect();
            if !front_blocks.is_empty() {
                starts.insert(0, ("Front matter".to_string(), first_page));
            }
        }
        starts.sort_by_key(|(_, page)| *page);
        for (i, (title, page)) in starts.iter().enumerate() {
            let end_page = starts.get(i + 1).map(|(_, p)| *p).unwrap_or(i32::MAX);
            let items: Vec<&WithId> = with_ids
                .iter()
                .filter(|b| b.block.source_page >= *page && b.block.source_page < end_page)
                .collect();
            let chapter_id = format!("{document_id}-c{i}");
            chapters.push(make_chapter(
                title,
                *page,
                &items,
                &chapter_id,
                i,
                document_id,
            ));
        }
        let first_start = starts[0].1;
        if first_start > first_page {
            let front_items: Vec<&WithId> = with_ids
                .iter()
                .filter(|b| b.block.source_page < first_start)
                .collect();
            if !front_items.is_empty() {
                let chapter = make_chapter(
                    "Front matter",
                    first_page,
                    &front_items,
                    &format!("{document_id}-c-front"),
                    0,
                    document_id,
                );
                chapters.insert(0, chapter);
            }
        }
        for (i, chapter) in chapters.iter_mut().enumerate() {
            chapter.order_index = i as i64;
            chapter.id = format!("{document_id}-c{i}");
            for paragraph in &mut chapter.paragraphs {
                paragraph.chapter_id = chapter.id.clone();
            }
        }

        let target_for_page = |page: i32, title: &str| -> (usize, String) {
            let mut best_index = 0usize;
            for (idx, chapter) in chapters.iter().enumerate() {
                if chapter.start_page <= page {
                    best_index = idx;
                }
            }
            let chapter = &chapters[best_index];
            let normalized_title = normalize_title(title);
            let matched = if !normalized_title.is_empty() {
                chapter
                    .paragraphs
                    .iter()
                    .find(|p| p.source_page == page && normalize_title(&p.text) == normalized_title)
                    .or_else(|| {
                        chapter
                            .paragraphs
                            .iter()
                            .find(|p| normalize_title(&p.text) == normalized_title)
                    })
            } else {
                None
            };
            let in_chapter = matched
                .or_else(|| chapter.paragraphs.iter().find(|p| p.source_page >= page))
                .or_else(|| chapter.paragraphs.first());
            (
                best_index,
                in_chapter.map(|p| p.id.clone()).unwrap_or_default(),
            )
        };

        let mut parent_stack: Vec<(i32, String)> = Vec::new();
        for (index, entry) in cleaned_outline.iter().enumerate() {
            let (chapter_index, paragraph_id) = target_for_page(entry.page, &entry.title);
            let depth = (entry.depth - chapter_level).max(0);
            while let Some((top_depth, _)) = parent_stack.last() {
                if *top_depth >= depth {
                    parent_stack.pop();
                } else {
                    break;
                }
            }
            let parent_id = parent_stack.last().map(|(_, id)| id.clone());
            let id = format!("{document_id}-t{index}");
            toc.push(TocEntry {
                id: id.clone(),
                parent_id,
                title: entry.title.clone(),
                depth,
                order_index: index,
                target_chapter_id: chapters[chapter_index].id.clone(),
                target_paragraph_id: paragraph_id,
            });
            parent_stack.push((depth, id));
        }
        return StructureResult { chapters, toc };
    }

    // No outline: headings become chapters.
    let heading_indices: Vec<usize> = with_ids
        .iter()
        .enumerate()
        .filter(|(_, entry)| entry.block.kind == ParagraphKind::Heading)
        .map(|(index, _)| index)
        .collect();
    if !heading_indices.is_empty() {
        struct Spec {
            title: String,
            start: usize,
            end: usize,
            start_page: i32,
            heading: Option<usize>,
        }
        let mut specs: Vec<Spec> = Vec::new();
        if heading_indices[0] > 0 {
            specs.push(Spec {
                title: "Front matter".to_string(),
                start: 0,
                end: heading_indices[0],
                start_page: with_ids[0].block.source_page,
                heading: None,
            });
        }
        for (i, start) in heading_indices.iter().enumerate() {
            let end = heading_indices
                .get(i + 1)
                .copied()
                .unwrap_or(with_ids.len());
            specs.push(Spec {
                title: js_trim(&with_ids[*start].block.text).to_string(),
                start: *start,
                end,
                start_page: with_ids[*start].block.source_page,
                heading: Some(*start),
            });
        }
        for (i, spec) in specs.iter().enumerate() {
            let chapter_id = format!("{document_id}-c{i}");
            let items: Vec<&WithId> = with_ids[spec.start..spec.end].iter().collect();
            chapters.push(make_chapter(
                &spec.title,
                spec.start_page,
                &items,
                &chapter_id,
                i,
                document_id,
            ));
            let toc_index = toc.len();
            if let Some(heading_index) = spec.heading {
                toc.push(TocEntry {
                    id: format!("{document_id}-t{toc_index}"),
                    parent_id: None,
                    title: spec.title.clone(),
                    depth: 0,
                    order_index: toc_index,
                    target_chapter_id: chapter_id,
                    target_paragraph_id: with_ids[heading_index].id.clone(),
                });
            } else {
                toc.push(TocEntry {
                    id: format!("{document_id}-t{toc_index}"),
                    parent_id: None,
                    title: "Front matter".to_string(),
                    depth: 0,
                    order_index: toc_index,
                    target_chapter_id: chapter_id,
                    target_paragraph_id: format!("{document_id}-p0"),
                });
            }
        }
        return StructureResult { chapters, toc };
    }

    // No outline and no headings: one Document chapter, one TOC entry per page.
    let chapter_id = format!("{document_id}-c0");
    let all_items: Vec<&WithId> = with_ids.iter().collect();
    chapters.push(make_chapter(
        "Document",
        first_page,
        &all_items,
        &chapter_id,
        0,
        document_id,
    ));
    let mut pages: Vec<i32> = with_ids
        .iter()
        .map(|b| b.block.source_page)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    pages.sort_unstable();
    for page_number in pages {
        let Some(first) = with_ids.iter().find(|b| b.block.source_page == page_number) else {
            continue;
        };
        let toc_index = toc.len();
        toc.push(TocEntry {
            id: format!("{document_id}-t{toc_index}"),
            parent_id: None,
            title: format!("Page {page_number}"),
            depth: 0,
            order_index: toc_index,
            target_chapter_id: chapter_id.clone(),
            target_paragraph_id: first.id.clone(),
        });
    }
    StructureResult { chapters, toc }
}

/// Flattens a PDF outline tree into pre-order entries with resolved pages,
/// using a map from outline destination keys to page numbers.
pub fn flatten_outline_tree(
    tree: &[OutlineNode],
    pages: &HashMap<String, i32>,
) -> Vec<OutlineItem> {
    flatten_outline_tree_with(tree, |dest| {
        dest.as_ref().and_then(|key| pages.get(key).copied())
    })
}

pub fn flatten_outline_tree_with<F>(tree: &[OutlineNode], resolve_page: F) -> Vec<OutlineItem>
where
    F: Fn(&Option<String>) -> Option<i32>,
{
    fn walk<F: Fn(&Option<String>) -> Option<i32>>(
        nodes: &[OutlineNode],
        depth: i32,
        resolve_page: &F,
        result: &mut Vec<OutlineItem>,
    ) {
        for node in nodes {
            let page = resolve_page(&node.dest);
            if let Some(page) = page {
                if page > 0 {
                    result.push(OutlineItem {
                        title: node.title.clone(),
                        depth,
                        page,
                    });
                }
            }
            if !node.items.is_empty() {
                walk(&node.items, depth + 1, resolve_page, result);
            }
        }
    }
    let mut result = Vec::new();
    walk(tree, 0, &resolve_page, &mut result);
    result
}

pub fn build_description(blocks: &[ExtractedBlock], fallback: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut length = 0usize;
    for block in blocks {
        if block.kind != ParagraphKind::Body {
            continue;
        }
        parts.push(js_trim(&block.text).to_string());
        length += utf16_len(&block.text);
        if length >= 220 {
            break;
        }
    }
    let joined = parts.join(" ");
    let text = collapse_whitespace(&joined);
    if text.is_empty() {
        return fallback.to_string();
    }
    if utf16_len(&text) > 320 {
        let units: Vec<u16> = text.encode_utf16().collect();
        return format!("{}…", utf16_to_string(&units[..317]));
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(text: &str, left: f64, top: f64, width: f64, font_size: f64) -> LayoutLine {
        LayoutLine {
            text: text.to_string(),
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
    fn groups_fragments_and_keeps_spaces() {
        let frags = vec![
            TextFragment {
                text: "Hello".into(),
                left: 20.0,
                top: 20.0,
                right: 45.0,
                bottom: 30.0,
                font_size: 10.0,
                ..Default::default()
            },
            TextFragment {
                text: "world".into(),
                left: 50.0,
                top: 20.0,
                right: 75.0,
                bottom: 30.0,
                font_size: 10.0,
                ..Default::default()
            },
        ];
        let lines = build_lines(&frags, 600.0, 800.0);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].text, "Hello world");
    }

    #[test]
    fn dehyphenates_paragraph_lines() {
        let lines = vec![
            line("An appro-", 60.0, 120.0, 110.0, 10.0),
            line("priate word.", 60.0, 132.0, 110.0, 10.0),
        ];
        let stats = PageLayoutStats {
            median_font_size: 10.0,
            median_spacing: 12.0,
        };
        let blocks = layout_page_blocks(&lines, 1, 600.0, 800.0, stats);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].text, "An appropriate word.");
    }

    #[test]
    fn builds_outline_structure() {
        let block = |text: &str, page: i32, kind: ParagraphKind| ExtractedBlock {
            kind,
            text: text.to_string(),
            source_page: page,
            layout: ParagraphLayout::default(),
            font_size: 10.0,
            line_count: 1,
            bounds: [0.1, 0.1, 0.9, 0.2],
            ..Default::default()
        };
        let blocks = vec![
            block("Preface", 1, ParagraphKind::Body),
            block("Chapter 1", 2, ParagraphKind::Heading),
            block("Body", 2, ParagraphKind::Body),
        ];
        let structure = build_structure(&blocks, &[], "book1");
        let titles: Vec<&str> = structure
            .chapters
            .iter()
            .map(|c| c.title.as_str())
            .collect();
        assert_eq!(titles, vec!["Front matter", "Chapter 1"]);
        assert_eq!(structure.toc.len(), 2);
    }
}
