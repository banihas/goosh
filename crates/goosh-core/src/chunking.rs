//! Narration chunking, sentence segmentation and pagination measurement
//! helpers. Ports `apps/web/src/lib/narration.ts`,
//! `lib/features/tts/tts_chunker.dart`, `speech_chunking.dart`,
//! `sentence_bounds.dart`, and `apps/web/src/lib/readerLayout.ts`.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::text_filter::{
    filter_paragraph_text, filtered_is_empty, is_paragraph_excluded_by_ai_filters, original_range,
    original_ranges, summarize_text_filter,
};
use crate::types::{
    FilteredParagraphText, NarrationUnit, Paragraph, ParagraphKind, ParagraphLayout, StoredChapter,
    TextFilterSettings,
};
use crate::util::{js_trim, js_unit_is_whitespace, utf16_len, utf16_slice, utf16_to_string};

/// One contiguous UTF-16 code-unit range (`{start, end}`).
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TextRange {
    pub start: usize,
    pub end: usize,
}

/// JS narration `SENTENCE_PATTERN` matches:
/// `/[^.!?\n]+(?:[.!?]+["'\u201D\u2019)\]]*|(?=\n)|$)/g`.
fn sentence_matches_units(units: &[u16]) -> Vec<(usize, usize)> {
    let mut matches = Vec::new();
    let len = units.len();
    let mut i = 0usize;
    while i < len {
        let unit = units[i];
        if matches!(unit, 0x2E | 0x21 | 0x3F | 0x0A) {
            i += 1;
            continue;
        }
        let start = i;
        while i < len && !matches!(units[i], 0x2E | 0x21 | 0x3F | 0x0A) {
            i += 1;
        }
        if i < len && matches!(units[i], 0x2E | 0x21 | 0x3F) {
            while i < len && matches!(units[i], 0x2E | 0x21 | 0x3F) {
                i += 1;
            }
            while i < len && matches!(units[i], 0x22 | 0x27 | 0x201D | 0x2019 | 0x29 | 0x5D) {
                i += 1;
            }
        }
        if i > start {
            matches.push((start, i));
        }
    }
    matches
}

/// Splits filtered paragraph text into sentence units that keep their mapping
/// back to the original paragraph offsets. Mirrors `buildNarrationUnits`.
pub fn build_narration_units(
    document_id: &str,
    chapters: &[StoredChapter],
    settings: &TextFilterSettings,
) -> Vec<NarrationUnit> {
    let default_layout = ParagraphLayout::default();
    let mut units: Vec<NarrationUnit> = Vec::new();
    for chapter in chapters {
        for paragraph in &chapter.paragraphs {
            if paragraph.kind == ParagraphKind::PagePlaceholder {
                continue;
            }
            let layout = paragraph.layout.as_ref().unwrap_or(&default_layout);
            let filtered = filter_paragraph_text(&paragraph.text, layout, settings);
            if js_trim(&filtered.text).is_empty() {
                continue;
            }
            let filtered_units: Vec<u16> = filtered.text.encode_utf16().collect();
            let original_units: Vec<u16> = paragraph.text.encode_utf16().collect();
            let original_len = original_units.len();
            for (filtered_start, filtered_end) in sentence_matches_units(&filtered_units) {
                let raw = &filtered_units[filtered_start..filtered_end];
                let raw_string = utf16_to_string(raw);
                if js_trim(&raw_string).is_empty() {
                    continue;
                }
                let mut lead = 0usize;
                while lead < raw.len() && js_unit_is_whitespace(raw[lead]) {
                    lead += 1;
                }
                let mut trail = 0usize;
                while trail < raw.len() - lead && js_unit_is_whitespace(raw[raw.len() - 1 - trail])
                {
                    trail += 1;
                }
                let f_start = filtered_start + lead;
                let f_end = filtered_start + raw.len() - trail;
                if f_end <= f_start {
                    continue;
                }
                let speak_text = utf16_to_string(&raw[lead..raw.len() - trail]);
                if speak_text.is_empty() {
                    continue;
                }
                let mapped = original_range(&filtered, f_start, f_end);
                let original_start = mapped.map(|m| m.0).unwrap_or(0);
                let original_end = mapped.map(|m| m.1.max(m.0 + 1)).unwrap_or(original_len);
                let clamped_start = original_start.min(original_len.saturating_sub(1));
                let clamped_end = original_end.max(original_start + 1).min(original_len);
                units.push(NarrationUnit {
                    index: units.len(),
                    document_id: document_id.to_string(),
                    chapter_id: chapter.id.clone(),
                    chapter_title: chapter.title.clone(),
                    paragraph_id: paragraph.id.clone(),
                    speak_text: speak_text.clone(),
                    display_text: speak_text,
                    original_start: clamped_start,
                    original_end: clamped_end,
                });
            }
        }
    }
    units
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SentenceRange {
    pub start: usize,
    pub end: usize,
    pub filtered: String,
}

/// Sentence ranges for a single paragraph (used by the reader highlight and
/// the Text Filter preview). Mirrors `sentenceRangesForParagraph`.
pub fn sentence_ranges_for_paragraph(
    text: &str,
    settings: &TextFilterSettings,
    layout: &ParagraphLayout,
) -> Vec<SentenceRange> {
    let filtered: FilteredParagraphText = filter_paragraph_text(text, layout, settings);
    if js_trim(&filtered.text).is_empty() {
        return Vec::new();
    }
    let units: Vec<u16> = filtered.text.encode_utf16().collect();
    let mut result = Vec::new();
    for (start, end) in sentence_matches_units(&units) {
        let raw = utf16_to_string(&units[start..end]);
        if js_trim(&raw).is_empty() {
            continue;
        }
        if let Some(mapped) = original_range(&filtered, start, end) {
            result.push(SentenceRange {
                start: mapped.0,
                end: mapped.1,
                filtered: js_trim(&raw).to_string(),
            });
        }
    }
    result
}

// ---- Dart sentence bounds and speech chunking -----------------------------

fn dart_is_term(unit: u16) -> bool {
    matches!(unit, 0x2E | 0x21 | 0x3F | 0x2026)
}

fn dart_is_quote(unit: u16) -> bool {
    matches!(unit, 0x22 | 0x27 | 0x201D | 0x2019 | 0x29)
}

fn dart_is_ws(unit: u16) -> bool {
    matches!(unit, 0x20 | 0x0A | 0x0D | 0x09)
}

/// Enumerates sentence spans in `text` using Dart `sentenceSpans` rules.
/// Leading/trailing whitespace is excluded; whitespace-only text yields none.
pub fn sentence_spans(text: &str) -> Vec<TextRange> {
    if js_trim(text).is_empty() {
        return Vec::new();
    }
    let units: Vec<u16> = text.encode_utf16().collect();
    let length = units.len();
    let mut spans: Vec<TextRange> = Vec::new();
    let mut cursor = 0usize;
    while cursor < length {
        while cursor < length && dart_is_ws(units[cursor]) {
            cursor += 1;
        }
        if cursor >= length {
            break;
        }
        let start = cursor;
        let mut end: Option<usize> = None;
        for i in cursor..length {
            if !dart_is_term(units[i]) {
                continue;
            }
            let mut j = i + 1;
            while j < length && dart_is_quote(units[j]) {
                j += 1;
            }
            if j >= length || dart_is_ws(units[j]) {
                end = Some(j);
                break;
            }
        }
        match end {
            None => {
                let mut tail = length;
                while tail > start && dart_is_ws(units[tail - 1]) {
                    tail -= 1;
                }
                if tail > start {
                    spans.push(TextRange { start, end: tail });
                }
                break;
            }
            Some(e) => {
                spans.push(TextRange { start, end: e });
                cursor = e;
            }
        }
    }
    spans
}

/// Returns the sentence containing `char_index` in paragraph text.
pub fn sentence_bounds_at(text: &str, char_index: usize) -> TextRange {
    let units: Vec<u16> = text.encode_utf16().collect();
    let length = units.len();
    if length == 0 {
        return TextRange { start: 0, end: 0 };
    }
    let idx = char_index.min(length - 1);
    let mut start = 0usize;
    for i in (0..idx).rev() {
        if !dart_is_term(units[i]) {
            continue;
        }
        let mut j = i + 1;
        while j < length && dart_is_quote(units[j]) {
            j += 1;
        }
        if j <= idx && (j >= length || dart_is_ws(units[j])) {
            start = j;
            while start < idx && start < length && dart_is_ws(units[start]) {
                start += 1;
            }
            break;
        }
    }
    let mut end = length;
    for i in idx..length {
        if !dart_is_term(units[i]) {
            continue;
        }
        let mut j = i + 1;
        while j < length && dart_is_quote(units[j]) {
            j += 1;
        }
        end = j;
        break;
    }
    if start > idx {
        start = 0;
    }
    if end <= start {
        return TextRange {
            start: 0,
            end: length,
        };
    }
    TextRange { start, end }
}

const TTS_MAX_SEGMENT_CHARS: usize = 1200;

fn tts_is_whitespace(unit: u16) -> bool {
    matches!(unit, 0x20 | 0x0A | 0x0D | 0x09 | 0x00A0)
}

fn tts_is_sentence_end(unit: u16) -> bool {
    matches!(unit, 0x2E | 0x21 | 0x3F | 0x2026)
}

fn tts_is_closing_quote(unit: u16) -> bool {
    matches!(unit, 0x22 | 0x27 | 0x201D | 0x2019 | 0x29)
}

fn last_sentence_break(units: &[u16], start: usize, limit_end: usize) -> Option<usize> {
    let length = units.len();
    let mut i = limit_end;
    while i > start {
        i -= 1;
        if !tts_is_sentence_end(units[i]) {
            continue;
        }
        let mut j = i + 1;
        while j < length && j < limit_end + 8 && tts_is_closing_quote(units[j]) {
            j += 1;
        }
        if j >= length || tts_is_whitespace(units[j]) {
            return Some(if j > limit_end { limit_end } else { j });
        }
    }
    None
}

fn last_word_break(units: &[u16], start: usize, limit_end: usize) -> Option<usize> {
    let mut i = limit_end;
    while i > start + 1 {
        i -= 1;
        if tts_is_whitespace(units[i]) {
            return Some(i);
        }
    }
    None
}

/// Splits text longer than `max_chars` at sentence boundaries, then word
/// boundaries (Dart `splitTextOffsets`).
pub fn split_text_offsets(text: &str, max_chars: usize) -> Vec<TextRange> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let length = units.len();
    if js_trim(text).is_empty() {
        return Vec::new();
    }
    if length <= max_chars {
        return vec![TextRange {
            start: 0,
            end: length,
        }];
    }
    let mut result = Vec::new();
    let mut cursor = 0usize;
    while cursor < length {
        while cursor < length && tts_is_whitespace(units[cursor]) {
            cursor += 1;
        }
        if cursor >= length {
            break;
        }
        let mut end = cursor + max_chars;
        if end >= length {
            end = length;
        } else {
            let sentence = last_sentence_break(&units, cursor, end);
            if let Some(sb) = sentence.filter(|&s| s > cursor) {
                end = sb;
            } else if let Some(wb) = last_word_break(&units, cursor, end).filter(|&w| w > cursor) {
                end = wb;
            }
        }
        let mut trimmed_end = end;
        while trimmed_end > cursor && tts_is_whitespace(units[trimmed_end - 1]) {
            trimmed_end -= 1;
        }
        if trimmed_end <= cursor {
            trimmed_end = (cursor + max_chars).clamp(cursor + 1, length);
        }
        result.push(TextRange {
            start: cursor,
            end: trimmed_end,
        });
        cursor = trimmed_end;
    }
    result
}

/// Splits text into short utterance chunks at sentence boundaries first, then
/// word boundaries (Dart `splitSpeechUtterances`).
pub fn split_speech_utterances(text: &str, max_chars: usize) -> Vec<TextRange> {
    let units: Vec<u16> = text.encode_utf16().collect();
    let length = units.len();
    if js_trim(text).is_empty() {
        return Vec::new();
    }
    if length <= max_chars {
        return vec![TextRange {
            start: 0,
            end: length,
        }];
    }
    let mut result: Vec<TextRange> = Vec::new();
    let sentences = sentence_spans(text);
    let mut cursor = 0usize;
    fn skip_ws(units: &[u16], mut i: usize) -> usize {
        while i < units.len() && tts_is_whitespace(units[i]) {
            i += 1;
        }
        i
    }
    fn trailing_trim(units: &[u16], start: usize, mut end: usize) -> usize {
        while end > start && tts_is_whitespace(units[end - 1]) {
            end -= 1;
        }
        end
    }
    fn emit_range(
        units: &[u16],
        result: &mut Vec<TextRange>,
        cursor: &mut usize,
        max_chars: usize,
        raw_start: usize,
        raw_end: usize,
    ) {
        let mut start = skip_ws(units, raw_start);
        let end = trailing_trim(units, start, raw_end);
        if end <= start {
            *cursor = raw_end;
            return;
        }
        while end - start > max_chars {
            let mut split = start + max_chars;
            // Dart `text.lastIndexOf(RegExp(r'\s'), split)` searches backward
            // from `split` inclusive for the last JS/Dart whitespace unit.
            let mut space: Option<usize> = None;
            let mut idx = split;
            loop {
                let ch = char::from_u32(units[idx] as u32).unwrap_or('\0');
                if crate::util::js_is_whitespace(ch) || (0xD800..=0xDFFF).contains(&units[idx]) {
                    space = Some(idx);
                    break;
                }
                if idx == 0 {
                    break;
                }
                idx -= 1;
            }
            if let Some(space_idx) = space {
                if space_idx > start {
                    split = space_idx;
                }
            }
            let piece_end = trailing_trim(units, start, split);
            if piece_end > start {
                result.push(TextRange {
                    start,
                    end: piece_end,
                });
            }
            start = skip_ws(units, split);
        }
        if end > start {
            result.push(TextRange { start, end });
        }
        *cursor = raw_end;
    }

    if sentences.is_empty() {
        emit_range(&units, &mut result, &mut cursor, max_chars, 0, length);
        return result;
    }
    let mut batch_start = sentences[0].start;
    let mut batch_end = sentences[0].end;
    for sentence in sentences.iter().skip(1) {
        let candidate_start = skip_ws(&units, batch_start);
        let candidate_end = trailing_trim(&units, candidate_start, sentence.end);
        if candidate_end.saturating_sub(candidate_start) <= max_chars {
            batch_end = sentence.end;
        } else {
            emit_range(
                &units,
                &mut result,
                &mut cursor,
                max_chars,
                batch_start,
                batch_end,
            );
            batch_start = sentence.start;
            batch_end = sentence.end;
        }
    }
    emit_range(
        &units,
        &mut result,
        &mut cursor,
        max_chars,
        batch_start,
        batch_end,
    );
    let piece_start = skip_ws(&units, cursor);
    let piece_end = trailing_trim(&units, piece_start, length);
    if piece_end > piece_start {
        emit_range(
            &units,
            &mut result,
            &mut cursor,
            max_chars,
            piece_start,
            piece_end,
        );
    }
    result
}

/// Device-speech watchdog estimate from `apps/web/src/lib/speech.ts`.
pub fn estimate_speech_duration_ms(text: &str, rate: f64) -> f64 {
    let words = js_trim(text).split_whitespace().count().max(1) as f64;
    f64::max(900.0, (words * 270.0) / rate + 1100.0)
}

/// Simple reading-time estimate (default 200 words/min) in seconds.
pub fn reading_time_seconds(text: &str, words_per_minute: f64) -> f64 {
    if words_per_minute <= 0.0 {
        return 0.0;
    }
    let words = js_trim(text).split_whitespace().count() as f64;
    (words / words_per_minute) * 60.0
}

// ---- Reader pagination measurement ---------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReaderPaginationSettings {
    pub font_size: f64,
    pub line_height: f64,
    pub measure: f64,
}

impl Default for ReaderPaginationSettings {
    fn default() -> Self {
        Self {
            font_size: 19.0,
            line_height: 1.65,
            measure: 66.0,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PaginationEntry {
    pub id: String,
    #[serde(default)]
    pub is_figure: bool,
    #[serde(default)]
    pub kind: ParagraphKind,
    #[serde(default)]
    pub text: String,
}

pub fn compute_lines_per_page(font_size: f64, line_height: f64) -> usize {
    let base = 30.0;
    let value = (base * (19.0 / font_size) * (1.65 / line_height)).round();
    value.max(14.0) as usize
}

pub fn estimate_entry_lines(entry: &PaginationEntry, settings: &ReaderPaginationSettings) -> f64 {
    if entry.is_figure {
        return 11.0;
    }
    let chars_per_line = f64::max(20.0, settings.measure * 0.9);
    if entry.kind == ParagraphKind::Code {
        let lines: usize = entry
            .text
            .split('\n')
            .map(|line| {
                f64::max(
                    1.0,
                    (utf16_len(line) as f64 / f64::max(20.0, chars_per_line * 0.72)).ceil(),
                ) as usize
            })
            .sum();
        return lines as f64 + 1.5;
    }
    let lines = f64::max(1.0, (utf16_len(&entry.text) as f64 / chars_per_line).ceil());
    if entry.kind == ParagraphKind::Heading {
        return f64::max(
            2.0,
            (utf16_len(&entry.text) as f64 / (chars_per_line * 0.8)).ceil(),
        ) + 1.2;
    }
    lines + 0.9
}

/// Paginates entries into pages of entry indices (TS `paginateEntries`).
pub fn paginate_entries(
    entries: &[PaginationEntry],
    settings: &ReaderPaginationSettings,
    lines_per_page: usize,
) -> Vec<Vec<usize>> {
    if entries.is_empty() {
        return vec![Vec::new()];
    }
    let limit = lines_per_page as f64;
    let mut pages: Vec<Vec<usize>> = Vec::new();
    let mut current: Vec<usize> = Vec::new();
    let mut used = 0.0f64;
    for (idx, entry) in entries.iter().enumerate() {
        let cost = estimate_entry_lines(entry, settings);
        if !current.is_empty() && used + cost > limit {
            pages.push(std::mem::take(&mut current));
            used = 0.0;
        }
        current.push(idx);
        used += cost;
    }
    if !current.is_empty() {
        pages.push(current);
    }
    if pages.is_empty() {
        vec![Vec::new()]
    } else {
        pages
    }
}

// ---- TTS segments with filtered offset maps ------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TtsOffsetSpan {
    pub filtered_start: usize,
    pub filtered_end: usize,
    pub original_start: usize,
    pub original_end: usize,
}

impl TtsOffsetSpan {
    pub fn is_gap(&self) -> bool {
        self.original_end <= self.original_start
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TtsSegment {
    pub id: String,
    pub paragraph_id: String,
    pub chapter_id: String,
    pub chapter_title: String,
    pub source_page: i32,
    pub start_offset: usize,
    pub end_offset: usize,
    pub text: String,
    #[serde(default)]
    pub offset_spans: Vec<TtsOffsetSpan>,
}

impl TtsSegment {
    pub fn original_ranges_for_filtered(
        &self,
        filtered_start: usize,
        filtered_end: usize,
    ) -> Vec<(usize, usize)> {
        if filtered_end <= filtered_start {
            return Vec::new();
        }
        if self.offset_spans.is_empty() {
            let length = utf16_len(&self.text);
            let a = self.start_offset + filtered_start.min(length);
            let b = self.start_offset + filtered_end.min(length);
            return if b > a { vec![(a, b)] } else { Vec::new() };
        }
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        for span in &self.offset_spans {
            if span.is_gap() {
                continue;
            }
            let a = filtered_start.max(span.filtered_start);
            let b = filtered_end.min(span.filtered_end);
            if b <= a {
                continue;
            }
            let span_filtered_len = span.filtered_end - span.filtered_start;
            let span_original_len = span.original_end - span.original_start;
            let use_offset = span_original_len == span_filtered_len;
            let orig_a = if use_offset {
                span.original_start + (a - span.filtered_start)
            } else {
                span.original_start
            };
            let orig_b = if use_offset {
                span.original_start + (b - span.filtered_start)
            } else {
                span.original_end
            };
            if orig_b <= orig_a {
                continue;
            }
            if let Some(last) = ranges.last_mut() {
                if last.1 == orig_a {
                    last.1 = orig_b;
                    continue;
                }
            }
            ranges.push((orig_a, orig_b));
        }
        ranges
    }

    pub fn contains_original_offset(&self, char_offset: usize) -> bool {
        if self.offset_spans.is_empty() {
            return char_offset >= self.start_offset && char_offset < self.end_offset;
        }
        self.offset_spans.iter().any(|span| {
            !span.is_gap() && char_offset >= span.original_start && char_offset < span.original_end
        })
    }
}

/// Builds TTS segments for paragraph inputs in reading order, attaching
/// filtered-to-original offset spans when a non-default Text Filter is active.
pub fn build_tts_segments(
    paragraphs: &[Paragraph],
    chapter_titles_by_id: &HashMap<String, String>,
    layouts: &HashMap<String, ParagraphLayout>,
    text_filter: &TextFilterSettings,
) -> Vec<TtsSegment> {
    let mut segments = Vec::new();
    let mut ordered: Vec<&Paragraph> = paragraphs.iter().collect();
    ordered.sort_by_key(|p| p.order_index);
    let filter_active = !summarize_text_filter(text_filter).is_default;
    let default_layout = ParagraphLayout::default();
    for paragraph in ordered {
        if paragraph.kind == ParagraphKind::PagePlaceholder {
            continue;
        }
        let chapter_title = chapter_titles_by_id
            .get(&paragraph.chapter_id)
            .cloned()
            .unwrap_or_default();
        let content = &paragraph.text;
        if !filter_active {
            for range in split_text_offsets(content, TTS_MAX_SEGMENT_CHARS) {
                let text = utf16_slice(
                    &content.encode_utf16().collect::<Vec<_>>(),
                    range.start,
                    range.end,
                );
                if js_trim(&text).is_empty() {
                    continue;
                }
                segments.push(TtsSegment {
                    id: format!("{}:{}-{}", paragraph.id, range.start, range.end),
                    paragraph_id: paragraph.id.clone(),
                    chapter_id: paragraph.chapter_id.clone(),
                    chapter_title: chapter_title.clone(),
                    source_page: paragraph.source_page,
                    start_offset: range.start,
                    end_offset: range.end,
                    text,
                    offset_spans: Vec::new(),
                });
            }
            continue;
        }
        let layout = layouts
            .get(&paragraph.id)
            .or(paragraph.layout.as_ref())
            .unwrap_or(&default_layout);
        if is_paragraph_excluded_by_ai_filters(layout, text_filter) {
            continue;
        }
        let filtered = filter_paragraph_text(content, layout, text_filter);
        if filtered_is_empty(&filtered) {
            continue;
        }
        let filtered_units: Vec<u16> = filtered.text.encode_utf16().collect();
        for range in split_text_offsets(&filtered.text, TTS_MAX_SEGMENT_CHARS) {
            let text = utf16_slice(&filtered_units, range.start, range.end);
            if js_trim(&text).is_empty() {
                continue;
            }
            let ranges = original_ranges(&filtered, range.start, range.end);
            if ranges.is_empty() {
                continue;
            }
            let first_original = ranges[0].0;
            let last_original = ranges[ranges.len() - 1].1;
            let mut local_spans: Vec<TtsOffsetSpan> = Vec::new();
            for run in &filtered.runs {
                let a = range.start.max(run.filtered_start);
                let b = range.end.min(run.filtered_end);
                if b <= a || run.original_end <= run.original_start {
                    continue;
                }
                let use_offset = (run.original_end - run.original_start)
                    == (run.filtered_end - run.filtered_start);
                let orig_a = if use_offset {
                    run.original_start + (a - run.filtered_start)
                } else {
                    run.original_start
                };
                let orig_b = if use_offset {
                    run.original_start + (b - run.filtered_start)
                } else {
                    run.original_end
                };
                if orig_b <= orig_a {
                    continue;
                }
                local_spans.push(TtsOffsetSpan {
                    filtered_start: a - range.start,
                    filtered_end: b - range.start,
                    original_start: orig_a,
                    original_end: orig_b,
                });
            }
            segments.push(TtsSegment {
                id: format!("{}:{}-{}", paragraph.id, range.start, range.end),
                paragraph_id: paragraph.id.clone(),
                chapter_id: paragraph.chapter_id.clone(),
                chapter_title: chapter_title.clone(),
                source_page: paragraph.source_page,
                start_offset: first_original,
                end_offset: last_original,
                text,
                offset_spans: local_spans,
            });
        }
    }
    segments
}

/// Maps a paragraph-relative original offset to a segment-local filtered
/// offset. Returns 0 before the segment, `text.length` at/past the end, and
/// `None` when no span covers the offset.
pub fn filtered_offset_for_original_offset(
    segment: &TtsSegment,
    char_offset: usize,
) -> Option<usize> {
    if char_offset <= segment.start_offset {
        return Some(0);
    }
    if char_offset >= segment.end_offset {
        return Some(utf16_len(&segment.text));
    }
    let text_len = utf16_len(&segment.text);
    if text_len == 0 {
        return Some(0);
    }
    if segment.offset_spans.is_empty() {
        return Some((char_offset - segment.start_offset).min(text_len));
    }
    for span in &segment.offset_spans {
        if span.is_gap() {
            continue;
        }
        if char_offset >= span.original_start && char_offset < span.original_end {
            let span_filtered = span.filtered_end - span.filtered_start;
            let span_original = span.original_end - span.original_start;
            let local = if span_original == span_filtered {
                span.filtered_start + (char_offset - span.original_start)
            } else {
                span.filtered_start
            };
            return Some(local.min(text_len));
        }
    }
    for span in &segment.offset_spans {
        if span.is_gap() {
            continue;
        }
        if span.original_end > char_offset {
            return Some(span.filtered_start.min(text_len));
        }
    }
    None
}

fn trim_segment_at_local(
    segment: &TtsSegment,
    mut local: usize,
    fallback_start_offset: usize,
) -> Option<TtsSegment> {
    let units: Vec<u16> = segment.text.encode_utf16().collect();
    let text_len = units.len();
    if text_len == 0 {
        return None;
    }
    local = local.min(text_len);
    while local < text_len && matches!(units[local], 0x20 | 0x0A | 0x0D | 0x09) {
        local += 1;
    }
    if local >= text_len {
        return None;
    }
    let (new_start_offset, new_spans) = if segment.offset_spans.is_empty() {
        (segment.start_offset + local, Vec::new())
    } else {
        let mut first_mapped_start: Option<usize> = None;
        let mut spans = Vec::new();
        for span in &segment.offset_spans {
            if span.is_gap() || span.filtered_end <= local {
                continue;
            }
            let clamped_filtered_start = local.max(span.filtered_start);
            let span_filtered = span.filtered_end - span.filtered_start;
            let span_original = span.original_end - span.original_start;
            let original_start = if span_original == span_filtered {
                span.original_start + (clamped_filtered_start - span.filtered_start)
            } else {
                span.original_start
            };
            if first_mapped_start.is_none() {
                first_mapped_start = Some(original_start);
            }
            let original_end = span.original_end;
            if original_end <= original_start {
                continue;
            }
            spans.push(TtsOffsetSpan {
                filtered_start: clamped_filtered_start - local,
                filtered_end: span.filtered_end - local,
                original_start,
                original_end,
            });
        }
        (first_mapped_start.unwrap_or(fallback_start_offset), spans)
    };
    let trimmed_text = utf16_slice(&units, local, text_len);
    Some(TtsSegment {
        id: format!(
            "{}:{}-{}",
            segment.paragraph_id, new_start_offset, segment.end_offset
        ),
        paragraph_id: segment.paragraph_id.clone(),
        chapter_id: segment.chapter_id.clone(),
        chapter_title: segment.chapter_title.clone(),
        source_page: segment.source_page,
        start_offset: new_start_offset,
        end_offset: segment.end_offset,
        text: trimmed_text,
        offset_spans: new_spans,
    })
}

/// Trims a segment to begin at segment-local filtered offset `local_start`.
pub fn trim_tts_segment_to_filtered_offset(segment: &TtsSegment, local_start: usize) -> TtsSegment {
    let text_len = utf16_len(&segment.text);
    if text_len == 0 {
        return segment.clone();
    }
    let local = local_start.min(text_len);
    let mut skipped = local;
    let units: Vec<u16> = segment.text.encode_utf16().collect();
    while skipped < text_len && matches!(units[skipped], 0x20 | 0x0A | 0x0D | 0x09) {
        skipped += 1;
    }
    if skipped == 0 {
        return segment.clone();
    }
    if skipped >= text_len {
        return segment.clone();
    }
    trim_segment_at_local(segment, local, segment.start_offset + local)
        .unwrap_or_else(|| segment.clone())
}

/// Trims a segment so playback can begin at paragraph-relative original
/// `char_offset`; returns `None` at/before the segment start or when unmapped.
pub fn trim_tts_segment_to_offset(segment: &TtsSegment, char_offset: usize) -> Option<TtsSegment> {
    if char_offset <= segment.start_offset || !segment.contains_original_offset(char_offset) {
        return None;
    }
    let text_len = utf16_len(&segment.text);
    if text_len == 0 {
        return None;
    }
    let local = if segment.offset_spans.is_empty() {
        (char_offset - segment.start_offset).min(text_len)
    } else {
        let mut found: Option<usize> = None;
        for span in &segment.offset_spans {
            if span.is_gap() {
                continue;
            }
            if char_offset >= span.original_start && char_offset < span.original_end {
                let span_filtered = span.filtered_end - span.filtered_start;
                let span_original = span.original_end - span.original_start;
                found = Some(if span_original == span_filtered {
                    span.filtered_start + (char_offset - span.original_start)
                } else {
                    span.filtered_start
                });
                break;
            }
        }
        found?
    };
    trim_segment_at_local(segment, local, char_offset)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sentence_pattern_matches_ts_semantics() {
        let units: Vec<u16> = "One. Two! Three?\nFour".encode_utf16().collect();
        let matches: Vec<String> = sentence_matches_units(&units)
            .into_iter()
            .map(|(s, e)| utf16_to_string(&units[s..e]))
            .collect();
        assert_eq!(matches, vec!["One.", " Two!", " Three?", "Four"]);
    }

    #[test]
    fn split_text_offsets_prefers_sentence_then_word() {
        let text = "First sentence here. Second sentence is much longer than the limit.";
        let ranges = split_text_offsets(text, 30);
        let units: Vec<u16> = text.encode_utf16().collect();
        let pieces: Vec<String> = ranges
            .iter()
            .map(|r| utf16_to_string(&units[r.start..r.end]))
            .collect();
        assert_eq!(pieces[0], "First sentence here.");
        assert!(pieces.iter().all(|p| utf16_len(p) <= 30));
    }

    #[test]
    fn speech_utterances_stay_under_limit() {
        let text = "One sentence. Another sentence that is fairly long and should be split safely.";
        let ranges = split_speech_utterances(text, 40);
        assert!(!ranges.is_empty());
        for r in &ranges {
            assert!(r.end - r.start <= 40);
        }
    }

    #[test]
    fn pagination_matches_reader_layout_profile() {
        assert_eq!(compute_lines_per_page(19.0, 1.65), 30);
        let entries = vec![
            PaginationEntry {
                id: "h".into(),
                is_figure: false,
                kind: ParagraphKind::Heading,
                text: "Chapter One".into(),
            },
            PaginationEntry {
                id: "p".into(),
                is_figure: false,
                kind: ParagraphKind::Body,
                text: "word ".repeat(100),
            },
        ];
        let settings = ReaderPaginationSettings {
            font_size: 19.0,
            line_height: 1.65,
            measure: 30.0,
        };
        let pages = paginate_entries(&entries, &settings, 6);
        assert_eq!(pages, vec![vec![0], vec![1]]);
    }
}
