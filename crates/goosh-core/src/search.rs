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

// ---- Library-wide lexical search support --------------------------------

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySearchFilters {
    #[serde(default)]
    pub format: Vec<String>,
    #[serde(default)]
    pub tag: Vec<String>,
    #[serde(default)]
    pub collection: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum SearchQueryTerm {
    Term { tokens: Vec<String> },
    Phrase { tokens: Vec<String> },
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ParsedLibraryQuery {
    #[serde(default)]
    pub terms: Vec<SearchQueryTerm>,
    #[serde(default)]
    pub filters: LibrarySearchFilters,
    #[serde(default)]
    pub has_text: bool,
    #[serde(default)]
    pub is_idle: bool,
    #[serde(default)]
    pub normalized_terms: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryToken {
    pub value: String,
    /// Original UTF-16 start offset.
    pub start: usize,
    /// Original UTF-16 end offset.
    pub end: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibraryMatchRange {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnippet {
    pub snippet: String,
    pub matches: Vec<LibraryMatchRange>,
    pub first_start: Option<usize>,
    pub first_end: Option<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LibraryTokenMatch {
    pub token_start: usize,
    pub token_end: usize,
    pub start: usize,
    pub end: usize,
}

fn is_library_filter_quote(ch: char) -> bool {
    ch == '"' || ch == '\''
}

pub fn normalize_library_filter_value(value: &str) -> String {
    let without_quotes: String = value
        .chars()
        .filter(|ch| !is_library_filter_quote(*ch))
        .collect();
    normalize_for_search(&without_quotes)
}

pub fn normalize_library_format_value(value: &str) -> String {
    let normalized = normalize_library_filter_value(value);
    match normalized.as_str() {
        "md" | "note" | "markdown-note" => "markdown".to_string(),
        other => other.to_string(),
    }
}

/// Tokenizes text into Unicode letter/number runs with normalized values and
/// original UTF-16 spans. Diacritics are folded.
pub fn tokenize_library_text(text: &str) -> Vec<LibraryToken> {
    let normalized = normalize_search_with_map(text);
    let chars: Vec<char> = normalized.text.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i].is_alphanumeric() {
            let start_index = i;
            let mut value = String::new();
            while i < chars.len() && chars[i].is_alphanumeric() {
                value.push(chars[i]);
                i += 1;
            }
            let start = normalized.starts.get(start_index).copied().unwrap_or(0);
            let end = normalized.ends.get(i - 1).copied().unwrap_or(start);
            tokens.push(LibraryToken { value, start, end });
        } else {
            i += 1;
        }
    }
    tokens
}

fn filter_prefix_at(chars: &[char]) -> Option<(&'static str, usize)> {
    for key in ["tag", "format", "collection"] {
        let key_chars: Vec<char> = key.chars().collect();
        if chars.len() <= key_chars.len() {
            continue;
        }
        let matches_key = key_chars
            .iter()
            .enumerate()
            .all(|(index, expected)| chars[index].to_ascii_lowercase() == *expected);
        if matches_key && chars[key_chars.len()] == ':' {
            return Some((key, key_chars.len() + 1));
        }
    }
    None
}

fn push_unique(list: &mut Vec<String>, value: String) {
    if !value.is_empty() && !list.contains(&value) {
        list.push(value);
    }
}

fn merge_explicit_filters(
    filters: &mut LibrarySearchFilters,
    explicit: Option<&LibrarySearchFilters>,
) {
    let Some(explicit) = explicit else { return };
    for value in &explicit.format {
        push_unique(&mut filters.format, normalize_library_format_value(value));
    }
    for value in &explicit.tag {
        push_unique(&mut filters.tag, normalize_library_filter_value(value));
    }
    for value in &explicit.collection {
        push_unique(
            &mut filters.collection,
            normalize_library_filter_value(value),
        );
    }
}

/// Parses library search input with the same rules as the web search module:
/// balanced quotes form exact phrases, `tag:`/`format:`/`collection:` tokens
/// become filters, and every other character/operator is ordinary text.
pub fn parse_library_query(
    raw: &str,
    explicit: Option<&LibrarySearchFilters>,
) -> ParsedLibraryQuery {
    let mut filters = LibrarySearchFilters::default();
    merge_explicit_filters(&mut filters, explicit);
    let mut terms: Vec<SearchQueryTerm> = Vec::new();
    let chars: Vec<char> = raw.chars().collect();
    let len = chars.len();
    let mut i = 0usize;

    while i < len {
        while i < len && crate::util::js_is_whitespace(chars[i]) {
            i += 1;
        }
        if i >= len {
            break;
        }

        if let Some((key, prefix_len)) = filter_prefix_at(&chars[i..]) {
            i += prefix_len;
            let value_chars: Vec<char>;
            if i < len && chars[i] == '"' {
                if let Some(relative_close) = chars[i + 1..].iter().position(|ch| *ch == '"') {
                    value_chars = chars[i + 1..i + 1 + relative_close].to_vec();
                    i = i + 1 + relative_close + 1;
                } else {
                    let start = i + 1;
                    let mut j = start;
                    while j < len && !crate::util::js_is_whitespace(chars[j]) {
                        j += 1;
                    }
                    value_chars = chars[start..j].to_vec();
                    i = j;
                }
            } else {
                let start = i;
                let mut j = i;
                while j < len && !crate::util::js_is_whitespace(chars[j]) {
                    j += 1;
                }
                value_chars = chars[start..j].to_vec();
                i = j;
            }
            let value: String = value_chars.into_iter().collect();
            match key {
                "format" => {
                    push_unique(&mut filters.format, normalize_library_format_value(&value))
                }
                "tag" => push_unique(&mut filters.tag, normalize_library_filter_value(&value)),
                "collection" => push_unique(
                    &mut filters.collection,
                    normalize_library_filter_value(&value),
                ),
                _ => {}
            }
            continue;
        }

        if chars[i] == '"' {
            if let Some(relative_close) = chars[i + 1..].iter().position(|ch| *ch == '"') {
                let inner: String = chars[i + 1..i + 1 + relative_close].iter().collect();
                i = i + 1 + relative_close + 1;
                let tokens: Vec<String> = tokenize_library_text(&inner)
                    .into_iter()
                    .map(|token| token.value)
                    .collect();
                if !tokens.is_empty() {
                    terms.push(SearchQueryTerm::Phrase { tokens });
                }
                continue;
            }
        }

        let start = i;
        let mut j = i;
        while j < len && !crate::util::js_is_whitespace(chars[j]) {
            j += 1;
        }
        let piece: String = chars[start..j].iter().collect();
        i = j;
        for token in tokenize_library_text(&piece) {
            terms.push(SearchQueryTerm::Term {
                tokens: vec![token.value],
            });
        }
    }

    let normalized_terms: Vec<String> = terms
        .iter()
        .flat_map(|term| match term {
            SearchQueryTerm::Term { tokens } | SearchQueryTerm::Phrase { tokens } => tokens.clone(),
        })
        .collect();
    let has_filters =
        !filters.format.is_empty() || !filters.tag.is_empty() || !filters.collection.is_empty();
    let has_text = !terms.is_empty();
    ParsedLibraryQuery {
        terms,
        filters,
        has_text,
        is_idle: js_trim(raw).is_empty() && !has_filters,
        normalized_terms,
    }
}

/// Builds a safe FTS5 MATCH expression from parsed terms. Only normalized
/// alphanumeric tokens are emitted, quoted, so user punctuation/operators can
/// never become FTS5 syntax.
pub fn fts5_match_expression(parsed: &ParsedLibraryQuery) -> Option<String> {
    let mut groups: Vec<String> = Vec::new();
    for term in &parsed.terms {
        match term {
            SearchQueryTerm::Term { tokens } => {
                if tokens.is_empty() {
                    continue;
                }
                let group = tokens
                    .iter()
                    .map(|token| format!("\"{token}\"*"))
                    .collect::<Vec<_>>()
                    .join(" ");
                groups.push(group);
            }
            SearchQueryTerm::Phrase { tokens } => {
                if tokens.is_empty() {
                    continue;
                }
                groups.push(format!("\"{}\"", tokens.join(" ")));
            }
        }
    }
    if groups.is_empty() {
        None
    } else {
        Some(groups.join(" AND "))
    }
}

pub fn find_library_term_matches(
    tokens: &[LibraryToken],
    term: &SearchQueryTerm,
) -> Vec<LibraryTokenMatch> {
    let mut matches = Vec::new();
    match term {
        SearchQueryTerm::Term {
            tokens: query_tokens,
        } => {
            let Some(needle) = query_tokens.first() else {
                return matches;
            };
            for (index, token) in tokens.iter().enumerate() {
                if token.value.starts_with(needle.as_str()) {
                    matches.push(LibraryTokenMatch {
                        token_start: index,
                        token_end: index + 1,
                        start: token.start,
                        end: token.end,
                    });
                }
            }
        }
        SearchQueryTerm::Phrase {
            tokens: query_tokens,
        } => {
            let length = query_tokens.len();
            if length == 0 {
                return matches;
            }
            let mut index = 0usize;
            while index + length <= tokens.len() {
                let all_match =
                    (0..length).all(|offset| tokens[index + offset].value == query_tokens[offset]);
                if all_match {
                    matches.push(LibraryTokenMatch {
                        token_start: index,
                        token_end: index + length,
                        start: tokens[index].start,
                        end: tokens[index + length - 1].end,
                    });
                    index += length;
                } else {
                    index += 1;
                }
            }
        }
    }
    matches
}

pub fn library_text_matches_all_terms(text: &str, terms: &[SearchQueryTerm]) -> bool {
    let tokens = tokenize_library_text(text);
    terms
        .iter()
        .all(|term| !find_library_term_matches(&tokens, term).is_empty())
}

fn merge_match_ranges(mut ranges: Vec<LibraryMatchRange>) -> Vec<LibraryMatchRange> {
    if ranges.len() <= 1 {
        return ranges;
    }
    ranges.sort_by(|a, b| a.start.cmp(&b.start).then(a.end.cmp(&b.end)));
    let mut merged: Vec<LibraryMatchRange> = Vec::new();
    for range in ranges {
        if let Some(last) = merged.last_mut() {
            if range.start <= last.end {
                if range.end > last.end {
                    last.end = range.end;
                }
                continue;
            }
        }
        merged.push(range);
    }
    merged
}

/// Builds a plain-text snippet with UTF-16 match ranges relative to the
/// snippet. Mirrors the web `buildSearchSnippet` contract.
pub fn build_library_snippet(
    text: &str,
    terms: &[SearchQueryTerm],
    context_before: usize,
    context_after: usize,
) -> LibrarySnippet {
    let tokens = tokenize_library_text(text);
    let mut all_matches: Vec<LibraryTokenMatch> = Vec::new();
    for term in terms {
        all_matches.extend(find_library_term_matches(&tokens, term));
    }
    if all_matches.is_empty() {
        let collapsed = collapse_whitespace(text);
        let limit = context_before + context_after;
        let units: Vec<u16> = collapsed.encode_utf16().collect();
        let limited = if units.len() > limit {
            format!("{}…", utf16_to_string(&units[..limit]))
        } else {
            collapsed
        };
        return LibrarySnippet {
            snippet: limited,
            matches: Vec::new(),
            first_start: None,
            first_end: None,
        };
    }

    all_matches.sort_by(|a, b| a.start.cmp(&b.start).then(a.end.cmp(&b.end)));
    let focus = all_matches[0].clone();
    let text_length = utf16_len(text);
    let window_start = focus.start.saturating_sub(context_before);
    let window_end = (focus.end + context_after).min(text_length);

    let mut chars: Vec<(char, usize, usize)> = Vec::new();
    let mut offset = 0usize;
    for ch in text.chars() {
        let start = offset;
        let end = offset + ch.len_utf16();
        offset = end;
        if end <= window_start || start >= window_end {
            continue;
        }
        if crate::util::js_is_whitespace(ch) {
            if let Some(last) = chars.last() {
                if last.0 != ' ' {
                    chars.push((' ', start, end));
                }
            }
        } else {
            chars.push((ch, start, end));
        }
    }
    while chars.last().map(|entry| entry.0 == ' ').unwrap_or(false) {
        chars.pop();
    }
    while !chars.is_empty() && chars[0].0 == ' ' {
        chars.remove(0);
    }

    let prefix = if window_start > 0 { "…" } else { "" };
    let suffix = if window_end < text_length { "…" } else { "" };
    let body: String = chars.iter().map(|entry| entry.0).collect();
    let snippet = format!("{prefix}{body}{suffix}");

    let mut utf16_starts: Vec<usize> = Vec::with_capacity(chars.len());
    let mut cursor = prefix.encode_utf16().count();
    for entry in &chars {
        utf16_starts.push(cursor);
        cursor += entry.0.len_utf16();
    }

    let mut ranges = Vec::new();
    for found in &all_matches {
        if found.end <= window_start || found.start >= window_end {
            continue;
        }
        let mut first_index: Option<usize> = None;
        let mut last_index: Option<usize> = None;
        for (index, entry) in chars.iter().enumerate() {
            if entry.0 == ' ' {
                continue;
            }
            if entry.2 > found.start && first_index.is_none() {
                first_index = Some(index);
            }
            if entry.1 < found.end {
                last_index = Some(index);
            }
        }
        let (Some(first_index), Some(last_index)) = (first_index, last_index) else {
            continue;
        };
        if last_index < first_index {
            continue;
        }
        let end = utf16_starts[last_index] + chars[last_index].0.len_utf16();
        ranges.push(LibraryMatchRange {
            start: utf16_starts[first_index],
            end,
        });
    }

    LibrarySnippet {
        snippet,
        matches: merge_match_ranges(ranges),
        first_start: Some(focus.start),
        first_end: Some(focus.end),
    }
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

#[cfg(test)]
mod library_tests {
    use super::*;

    #[test]
    fn library_query_semantics_and_safety() {
        let parsed = parse_library_query("Café AND (foo-bar) \"Reading Room\" tag:Research", None);
        assert!(parsed.has_text);
        assert_eq!(parsed.filters.tag, vec!["research".to_string()]);
        assert_eq!(parsed.normalized_terms[0], "cafe");
        assert_eq!(parsed.normalized_terms[1], "and");
        assert_eq!(parsed.normalized_terms[2], "foo");
        assert_eq!(parsed.normalized_terms[3], "bar");
        assert!(parsed.terms.iter().any(|term| matches!(
            term,
            SearchQueryTerm::Phrase { tokens }
                if tokens == &vec!["reading".to_string(), "room".to_string()]
        )));
        let expr = fts5_match_expression(&parsed).unwrap();
        assert!(expr.contains("\"cafe\"*"));
        assert!(expr.contains("\"reading room\""));
        assert!(!expr.contains('('));
        assert!(parse_library_query("   ", None).is_idle);
        let filter_only = parse_library_query("format:markdown tag:ideas", None);
        assert!(!filter_only.has_text);
        assert!(!filter_only.is_idle);
        assert_eq!(filter_only.filters.format, vec!["markdown".to_string()]);
        let quoted = parse_library_query("\"tag:not-filter\"", None);
        assert!(quoted.filters.tag.is_empty());
        assert_eq!(quoted.terms.len(), 1);
        assert!(matches!(
            &quoted.terms[0],
            SearchQueryTerm::Phrase { tokens } if tokens.len() == 3
        ));
        let operators = parse_library_query("OR NOT NEAR * - \"", None);
        assert!(operators.has_text);
        assert!(fts5_match_expression(&operators).is_some());
    }

    #[test]
    fn library_tokens_fold_diacritics_and_map_utf16_offsets() {
        let text = "The Café 東京 résumé";
        let tokens = tokenize_library_text(text);
        assert_eq!(
            tokens
                .iter()
                .map(|token| token.value.as_str())
                .collect::<Vec<_>>(),
            vec!["the", "cafe", "東京", "resume"]
        );
        let cafe = &tokens[1];
        assert_eq!(
            utf16_slice(
                &text.encode_utf16().collect::<Vec<_>>(),
                cafe.start,
                cafe.end
            ),
            "Café"
        );
    }

    #[test]
    fn library_snippet_highlights_terms_and_handles_no_match() {
        let long = format!("{} Café reading room {}", "a ".repeat(40), "b ".repeat(60));
        let terms = vec![SearchQueryTerm::Phrase {
            tokens: vec!["reading".into(), "room".into()],
        }];
        let snippet = build_library_snippet(&long, &terms, 24, 40);
        assert!(snippet.snippet.contains("reading room"));
        assert!(snippet.snippet.starts_with('…'));
        assert_eq!(snippet.matches.len(), 1);
        let units: Vec<u16> = snippet.snippet.encode_utf16().collect();
        let marked = utf16_to_string(&units[snippet.matches[0].start..snippet.matches[0].end]);
        assert_eq!(marked, "reading room");
        let empty = build_library_snippet("hello", &terms, 24, 40);
        assert!(empty.matches.is_empty());
        assert_eq!(empty.snippet, "hello");
    }

    #[test]
    fn prefix_and_phrase_matching_follow_shared_rules() {
        let tokens = tokenize_library_text("Cafeteria café plan");
        let prefix = SearchQueryTerm::Term {
            tokens: vec!["cafe".into()],
        };
        assert_eq!(find_library_term_matches(&tokens, &prefix).len(), 2);
        let wrong_order = SearchQueryTerm::Phrase {
            tokens: vec!["plan".into(), "cafe".into()],
        };
        assert!(find_library_term_matches(&tokens, &wrong_order).is_empty());
        let phrase = SearchQueryTerm::Phrase {
            tokens: vec!["cafe".into(), "plan".into()],
        };
        assert_eq!(find_library_term_matches(&tokens, &phrase).len(), 1);
        assert!(library_text_matches_all_terms("café plan", &[phrase]));
    }
}
