//! In-book search, Unicode/diacritic-normalized search, snippet building and
//! stable position keys. `search_paragraphs` and `search_snippet` match Dart
//! `lib/features/reader/book_search.dart`.

use std::cmp::Ordering;
use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use crate::types::{Paragraph, ParagraphKind};
use crate::util::{collapse_whitespace, js_trim, utf16_len, utf16_slice, utf16_to_string};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookSearchMatch {
    pub paragraph_id: String,
    pub chapter_id: String,
    pub chapter_title: String,
    pub start_offset: usize,
    pub end_offset: usize,
    pub snippet: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookSearchResult {
    pub matches: Vec<BookSearchMatch>,
    pub total_count: usize,
    pub truncated: bool,
}

impl BookSearchResult {
    pub fn empty() -> Self {
        Self::default()
    }
}

/// Builds a single-line context snippet around `start..end`, bounded around
/// the match with ellipses when truncated (UTF-16 offsets, Dart parity).
pub fn search_snippet(text: &str, start: usize, end: usize) -> String {
    search_snippet_with_context(text, start, end, 36, 64)
}

pub fn search_snippet_with_context(
    text: &str,
    start: usize,
    end: usize,
    context_before: usize,
    context_after: usize,
) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let len = units.len();
    let safe_start = start.min(len);
    let safe_end = end.min(len).max(safe_start);
    let from = safe_start.saturating_sub(context_before).min(len);
    let to = safe_end.saturating_add(context_after).min(len);
    let body = collapse_whitespace(&utf16_to_string(&units[from..to]));
    let prefix = if from > 0 { "…" } else { "" };
    let suffix = if to < len { "…" } else { "" };
    format!("{prefix}{body}{suffix}")
}

/// Searches extracted paragraph text case-insensitively (Flutter
/// `searchParagraphs`). Matches are bounded to `limit`; `totalCount` reports
/// the full number of matches.
pub fn search_paragraphs(
    paragraphs: &[Paragraph],
    query: &str,
    chapter_titles: &HashMap<String, String>,
    limit: usize,
) -> BookSearchResult {
    let needle = js_trim(query).to_lowercase();
    if needle.is_empty() || limit == 0 {
        return BookSearchResult::empty();
    }
    let needle_units: Vec<u16> = needle.encode_utf16().collect();
    let mut matches: Vec<BookSearchMatch> = Vec::new();
    let mut total = 0usize;
    for paragraph in paragraphs {
        if paragraph.kind == ParagraphKind::PagePlaceholder {
            continue;
        }
        let lower: Vec<u16> = paragraph.text.to_lowercase().encode_utf16().collect();
        let text_units: Vec<u16> = paragraph.text.encode_utf16().collect();
        let mut from = 0usize;
        while from + needle_units.len() <= lower.len() {
            let found = find_units(&lower, &needle_units, from);
            let Some(index) = found else { break };
            let end = index + needle_units.len();
            total += 1;
            if matches.len() < limit {
                let start_clamped = index.min(text_units.len());
                let end_clamped = end.min(text_units.len()).max(start_clamped);
                // Flutter slices the original text with lower-case offsets.
                let snippet = search_snippet(&paragraph.text, start_clamped, end_clamped);
                matches.push(BookSearchMatch {
                    paragraph_id: paragraph.id.clone(),
                    chapter_id: paragraph.chapter_id.clone(),
                    chapter_title: chapter_titles
                        .get(&paragraph.chapter_id)
                        .cloned()
                        .unwrap_or_default(),
                    start_offset: start_clamped,
                    end_offset: end_clamped,
                    snippet,
                });
            }
            from = if end > index { end } else { index + 1 };
        }
    }
    let truncated = total > matches.len();
    BookSearchResult {
        matches,
        total_count: total,
        truncated,
    }
}

/// Sorts paragraphs by order index and searches them (stable in-book rank).
pub fn search_book_sorted(
    paragraphs: &[Paragraph],
    query: &str,
    chapter_titles: &HashMap<String, String>,
    limit: usize,
) -> BookSearchResult {
    let mut ordered: Vec<Paragraph> = paragraphs.to_vec();
    ordered.sort_by_key(|p| p.order_index);
    search_paragraphs(&ordered, query, chapter_titles, limit)
}

fn find_units(haystack: &[u16], needle: &[u16], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= haystack.len() {
        return None;
    }
    let last = haystack.len().checked_sub(needle.len())?;
    let mut i = from;
    while i <= last {
        if haystack[i..i + needle.len()] == *needle {
            return Some(i);
        }
        i += 1;
    }
    None
}

// ---- Normalized search (Unicode case + diacritics + whitespace) ----------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedText {
    pub text: String,
    /// Original UTF-16 start offset for each normalized char.
    pub starts: Vec<usize>,
    /// Original UTF-16 end offset for each normalized char.
    pub ends: Vec<usize>,
}

fn normalize_chars(text: &str) -> (Vec<char>, Vec<usize>, Vec<usize>) {
    let mut chars: Vec<char> = Vec::new();
    let mut starts: Vec<usize> = Vec::new();
    let mut ends: Vec<usize> = Vec::new();
    let mut offset = 0usize;
    let mut pending_space: Option<(usize, usize)> = None;
    for ch in text.chars() {
        let ch_len = ch.len_utf16();
        let orig_start = offset;
        let orig_end = offset + ch_len;
        offset = orig_end;
        if crate::util::js_is_whitespace(ch) {
            if !chars.is_empty() && pending_space.is_none() {
                pending_space = Some((orig_start, orig_end));
            }
            continue;
        }
        if let Some((s, e)) = pending_space.take() {
            chars.push(' ');
            starts.push(s);
            ends.push(e);
        }
        let lower: String = ch.to_lowercase().collect();
        for decomposed in lower.nfd() {
            if is_combining_mark(decomposed) {
                // Extend the previous normalized character's original span.
                if let Some(last_end) = ends.last_mut() {
                    *last_end = orig_end;
                }
                continue;
            }
            chars.push(decomposed);
            starts.push(orig_start);
            ends.push(orig_end);
        }
    }
    (chars, starts, ends)
}

/// Normalizes text for searching: lowercase, NFD diacritic stripping,
/// whitespace collapsed and trimmed.
pub fn normalize_for_search(text: &str) -> String {
    let (chars, _, _) = normalize_chars(text);
    chars.into_iter().collect()
}

/// Normalized text with a map back to original UTF-16 offsets.
pub fn normalize_search_with_map(text: &str) -> NormalizedText {
    let (chars, starts, ends) = normalize_chars(text);
    NormalizedText {
        text: chars.into_iter().collect(),
        starts,
        ends,
    }
}

/// Case- and diacritic-insensitive search returning original UTF-16 ranges.
pub fn search_normalized(text: &str, query: &str) -> Vec<(usize, usize)> {
    let normalized = normalize_search_with_map(text);
    let needle: Vec<char> = normalize_for_search(query).chars().collect();
    if needle.is_empty() {
        return Vec::new();
    }
    find_in_units(&normalized, &needle)
}

/// Like [`search_normalized`], also returning snippets around each match.
pub fn search_normalized_with_snippets(text: &str, query: &str) -> Vec<(usize, usize, String)> {
    let normalized = normalize_search_with_map(text);
    let needle: Vec<char> = normalize_for_search(query).chars().collect();
    if needle.is_empty() {
        return Vec::new();
    }
    find_in_units(&normalized, &needle)
        .into_iter()
        .map(|(start, end)| {
            let snippet = search_snippet(text, start, end);
            (start, end, snippet)
        })
        .collect()
}

fn find_in_units(normalized: &NormalizedText, needle: &[char]) -> Vec<(usize, usize)> {
    let haystack: Vec<char> = normalized.text.chars().collect();
    let mut result = Vec::new();
    let mut i = 0usize;
    while i + needle.len() <= haystack.len() {
        if haystack[i..i + needle.len()] == *needle {
            let start = normalized.starts[i];
            let end = normalized.ends[i + needle.len() - 1];
            result.push((start, end));
            i += needle.len();
        } else {
            i += 1;
        }
    }
    result
}

// ---- Positions -----------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PositionKind {
    Reading,
    Listening,
}

impl PositionKind {
    pub fn as_str(self) -> &'static str {
        match self {
            PositionKind::Reading => "reading",
            PositionKind::Listening => "listening",
        }
    }
}

/// IndexedDB primary key used by the web client (`bookId:kind`).
pub fn position_key(document_id: &str, kind: PositionKind) -> String {
    format!("{document_id}:{}", kind.as_str())
}

/// Parses a position key. Book ids containing `:` stay intact because the kind
/// is resolved from the right-hand suffix.
pub fn parse_position_key(key: &str) -> Option<(String, PositionKind)> {
    let (document_id, kind) = key.rsplit_once(':')?;
    let kind = match kind {
        "reading" => PositionKind::Reading,
        "listening" => PositionKind::Listening,
        _ => return None,
    };
    Some((document_id.to_string(), kind))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReadingPosition {
    #[serde(default)]
    pub id: String,
    pub document_id: String,
    #[serde(default)]
    pub kind: Option<PositionKind>,
    #[serde(default)]
    pub chapter_id: String,
    #[serde(default)]
    pub paragraph_id: String,
    #[serde(default)]
    pub page_index: i64,
    #[serde(default)]
    pub percent: f64,
    #[serde(default)]
    pub updated_at: i64,
}

/// Ordering for stable position keys: book id, then kind, then persisted key.
pub fn compare_position_keys(a: &(String, PositionKind), b: &(String, PositionKind)) -> Ordering {
    a.0.cmp(&b.0).then_with(|| a.1.as_str().cmp(b.1.as_str()))
}

fn cmp_f64(a: f64, b: f64) -> Ordering {
    match (a.is_nan(), b.is_nan()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => a.partial_cmp(&b).unwrap_or(Ordering::Equal),
    }
}

/// Deterministic reading-position comparison: percent, page, then paragraph
/// identifiers. Used for resume/selection without depending on timestamps.
pub fn compare_positions(a: &ReadingPosition, b: &ReadingPosition) -> Ordering {
    a.document_id
        .cmp(&b.document_id)
        .then_with(|| {
            let ka = a.kind.map(PositionKind::as_str).unwrap_or("");
            let kb = b.kind.map(PositionKind::as_str).unwrap_or("");
            ka.cmp(kb)
        })
        .then_with(|| cmp_f64(a.percent, b.percent))
        .then_with(|| a.page_index.cmp(&b.page_index))
        .then_with(|| a.chapter_id.cmp(&b.chapter_id))
        .then_with(|| a.paragraph_id.cmp(&b.paragraph_id))
}

/// Returns the later-reading position of two positions for the same book/kind
/// using persistent ordering (percent, page, ids) rather than wall-clock times.
pub fn latest_position(a: &ReadingPosition, b: &ReadingPosition) -> ReadingPosition {
    if compare_positions(a, b) == Ordering::Less {
        b.clone()
    } else {
        a.clone()
    }
}

/// UTF-16 length re-export convenience for callers computing offsets.
pub fn offset_len(text: &str) -> usize {
    utf16_len(text)
}

/// Slice by UTF-16 offsets.
pub fn offset_slice(text: &str, start: usize, end: usize) -> String {
    utf16_slice(&text.encode_utf16().collect::<Vec<_>>(), start, end)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_case_insensitively_with_utf16_offsets() {
        let paragraph = Paragraph {
            id: "p1".into(),
            chapter_id: "c1".into(),
            text: "Hello World, hello.".into(),
            ..Default::default()
        };
        let mut titles = HashMap::new();
        titles.insert("c1".to_string(), "One".to_string());
        let result = search_paragraphs(&[paragraph], "HELLO", &titles, 10);
        assert_eq!(result.total_count, 2);
        assert_eq!(result.matches[0].start_offset, 0);
        assert_eq!(result.matches[0].end_offset, 5);
        assert_eq!(result.matches[1].start_offset, 13);
        assert!(!result.truncated);
    }

    #[test]
    fn snippet_matches_flutter_shape() {
        let text = "aaa bbb ccc ddd eee fff ggg hhh iii jjj kkk lll mmm nnn ooo ppp qqq rrr";
        let snippet = search_snippet(text, 60, 63);
        assert!(snippet.starts_with('…'));
        assert!(snippet.contains("mmm"));
    }

    #[test]
    fn normalized_search_handles_diacritics_and_cjk() {
        let text = "Café naïve résumé 東京";
        let matches = search_normalized(text, "cafe");
        assert_eq!(matches.len(), 1);
        assert_eq!(offset_slice(text, matches[0].0, matches[0].1), "Café");
        let cjk = search_normalized(text, "東京");
        assert_eq!(cjk.len(), 1);
        assert_eq!(offset_slice(text, cjk[0].0, cjk[0].1), "東京");
        assert_eq!(normalize_for_search("  Résumé\tNAÏVE "), "resume naive");
    }

    #[test]
    fn position_keys_round_trip() {
        let key = position_key("book:weird", PositionKind::Listening);
        assert_eq!(key, "book:weird:listening");
        let parsed = parse_position_key(&key).unwrap();
        assert_eq!(parsed.0, "book:weird");
        assert_eq!(parsed.1, PositionKind::Listening);
        assert!(parse_position_key("book:other").is_none());
    }
}
