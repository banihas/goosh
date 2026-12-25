//! Local library-wide lexical search backed by SQLite FTS5.
//!
//! The FTS table mirrors the web MiniSearch index contract: rows for each
//! document and each non-empty paragraph, with shared normalization, query
//! parsing, filters, snippets and deep links from `goosh_core::search`.

use std::collections::BTreeSet;

use goosh_core::search::{
    build_library_snippet, find_library_term_matches, fts5_match_expression,
    normalize_library_filter_value, parse_library_query, tokenize_library_text,
    LibrarySearchFilters, LibrarySnippet, LibraryToken, ParsedLibraryQuery, SearchQueryTerm,
};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const SEARCH_INDEX_VERSION: i64 = 1;
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatchRange {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultItem {
    pub document_id: String,
    pub format: String,
    pub group: String,
    pub title: String,
    pub chapter_id: Option<String>,
    pub chapter_title: Option<String>,
    pub paragraph_id: Option<String>,
    pub snippet: String,
    pub matches: Vec<SearchMatchRange>,
    pub score: f64,
    pub href: String,
    pub tags: Vec<String>,
    pub collection: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchGroups {
    pub notes: Vec<SearchResultItem>,
    pub documents: Vec<SearchResultItem>,
    pub passages: Vec<SearchResultItem>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub query: String,
    pub normalized_terms: Vec<String>,
    pub filters: LibrarySearchFilters,
    pub idle: bool,
    pub groups: SearchGroups,
    pub items: Vec<SearchResultItem>,
    pub total: usize,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchIndexStatus {
    pub state: String,
    pub indexed_documents: usize,
    pub total_documents: usize,
    pub progress: Option<f64>,
    pub version: i64,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
enum FilterValue {
    One(String),
    Many(Vec<String>),
}

#[derive(Clone, Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct SearchFiltersWire {
    format: Option<FilterValue>,
    tag: Option<FilterValue>,
    collection: Option<FilterValue>,
}

fn collect_filter(value: Option<FilterValue>) -> Vec<String> {
    match value {
        None => Vec::new(),
        Some(FilterValue::One(value)) => vec![value],
        Some(FilterValue::Many(values)) => values,
    }
}

/// Converts the web `SearchFilters` JSON shape (string or string[]) into the
/// shared Rust filter structure. Invalid shapes yield no filters rather than
/// an error, so malformed input never breaks search.
pub fn filters_from_value(value: Option<&Value>) -> Option<LibrarySearchFilters> {
    let value = value?;
    if value.is_null() {
        return None;
    }
    let Ok(wire) = serde_json::from_value::<SearchFiltersWire>(value.clone()) else {
        return None;
    };
    let filters = LibrarySearchFilters {
        format: collect_filter(wire.format),
        tag: collect_filter(wire.tag),
        collection: collect_filter(wire.collection),
    };
    if filters.format.is_empty() && filters.tag.is_empty() && filters.collection.is_empty() {
        None
    } else {
        Some(filters)
    }
}

fn jstr(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn jint(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(|item| {
        item.as_i64()
            .or_else(|| item.as_f64().map(|number| number as i64))
    })
}

fn array_strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn starts_with_ci(chars: &[char], at: usize, needle: &str) -> bool {
    for (offset, expected) in needle.chars().enumerate() {
        let index = at + offset;
        if index >= chars.len() || !chars[index].eq_ignore_ascii_case(&expected) {
            return false;
        }
    }
    true
}

/// Masks fenced code, inline code and URLs so inline tags never match there.
fn markdown_tag_mask(chars: &[char]) -> Vec<bool> {
    let mut flags = vec![false; chars.len()];
    let mut line_start = 0usize;
    let mut fence: Option<(char, usize)> = None;
    while line_start <= chars.len() {
        let mut line_end = line_start;
        while line_end < chars.len() && chars[line_end] != '\n' {
            line_end += 1;
        }
        let line: String = chars[line_start..line_end].iter().collect();
        let trimmed_start = line.trim_start_matches([' ', '\t']);
        if let Some((fence_char, fence_len)) = fence {
            for flag in &mut flags[line_start..line_end] {
                *flag = true;
            }
            let close = trimmed_start.trim_end_matches([' ', '\t', '\r']);
            if !close.is_empty()
                && close.chars().all(|ch| ch == fence_char)
                && close.chars().count() >= fence_len
            {
                fence = None;
            }
        } else {
            let first = trimmed_start.chars().next();
            if matches!(first, Some('`') | Some('~')) {
                let fence_char = first.unwrap_or('`');
                let run = trimmed_start
                    .chars()
                    .take_while(|ch| *ch == fence_char)
                    .count();
                if run >= 3 {
                    fence = Some((fence_char, run));
                    for flag in &mut flags[line_start..line_end] {
                        *flag = true;
                    }
                }
            }
        }
        if line_end >= chars.len() {
            break;
        }
        line_start = line_end + 1;
    }

    let mut index = 0usize;
    while index < chars.len() {
        if flags[index] || chars[index] != '`' {
            index += 1;
            continue;
        }
        let mut run = 1usize;
        while index + run < chars.len() && chars[index + run] == '`' && !flags[index + run] {
            run += 1;
        }
        let mut cursor = index + run;
        let mut close: Option<usize> = None;
        while cursor < chars.len() {
            if flags[cursor] {
                cursor += 1;
                continue;
            }
            if chars[cursor] == '`' {
                let mut close_run = 1usize;
                while cursor + close_run < chars.len()
                    && chars[cursor + close_run] == '`'
                    && !flags[cursor + close_run]
                {
                    close_run += 1;
                }
                if close_run == run {
                    close = Some(cursor);
                    break;
                }
                cursor += close_run;
                continue;
            }
            cursor += 1;
        }
        if let Some(close_index) = close {
            for flag in &mut flags[index..(close_index + run).min(chars.len())] {
                *flag = true;
            }
            index = close_index + run;
        } else {
            index += run;
        }
    }

    let mut index = 0usize;
    while index < chars.len() {
        if flags[index] {
            index += 1;
            continue;
        }
        let url_len = if starts_with_ci(chars, index, "https://") {
            Some(8)
        } else if starts_with_ci(chars, index, "http://") {
            Some(7)
        } else if starts_with_ci(chars, index, "www.") {
            Some(4)
        } else if chars[index] == ']' && chars.get(index + 1) == Some(&'(') {
            Some(2)
        } else {
            None
        };
        let Some(len) = url_len else {
            index += 1;
            continue;
        };
        let mut cursor = index + len;
        while cursor < chars.len()
            && !chars[cursor].is_whitespace()
            && !matches!(chars[cursor], '<' | '>' | '(' | ')' | '"' | '\'')
        {
            cursor += 1;
        }
        if len == 2 {
            while cursor < chars.len() && chars[cursor] != ')' && !chars[cursor].is_whitespace() {
                cursor += 1;
            }
            if cursor < chars.len() && chars[cursor] == ')' {
                cursor += 1;
            }
        }
        for flag in &mut flags[index..cursor] {
            *flag = true;
        }
        index = cursor.max(index + 1);
    }
    flags
}

/** Inline `#tag` extraction mirroring the shared TypeScript parser. */
pub fn extract_inline_tags(markdown: &str) -> Vec<String> {
    if !markdown.contains('#') {
        return Vec::new();
    }
    let chars: Vec<char> = markdown.chars().collect();
    let flags = markdown_tag_mask(&chars);
    let mut tags = Vec::new();
    let mut index = 0usize;
    while index < chars.len() {
        if flags[index] || chars[index] != '#' {
            index += 1;
            continue;
        }
        if index > 0 {
            let previous = chars[index - 1];
            if previous.is_alphanumeric()
                || matches!(previous, '_' | '&' | '/' | '.' | ':' | '#' | '-' | '\\')
            {
                index += 1;
                continue;
            }
        }
        let mut backslashes = 0usize;
        let mut cursor = index;
        while cursor > 0 && chars[cursor - 1] == '\\' {
            backslashes += 1;
            cursor -= 1;
        }
        if backslashes % 2 == 1 {
            index += 1;
            continue;
        }
        let body_start = index + 1;
        let Some(first) = chars.get(body_start) else {
            break;
        };
        if !(first.is_alphabetic() || *first == '_') {
            index += 1;
            continue;
        }
        let mut body_end = body_start + 1;
        while body_end < chars.len()
            && (chars[body_end].is_alphanumeric() || matches!(chars[body_end], '_' | '-' | '/'))
        {
            body_end += 1;
        }
        while body_end > body_start && matches!(chars[body_end - 1], '/' | '-') {
            body_end -= 1;
        }
        let body: String = chars[body_start..body_end].iter().collect();
        if body.chars().any(|ch| ch.is_alphabetic()) {
            tags.push(body);
        }
        index = body_end.max(index + 1);
    }
    tags
}

fn raw_tags(document: &Value) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut push = |raw: String| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let key = normalize_library_filter_value(trimmed.trim_start_matches('#'));
        if key.is_empty() || !seen.insert(key) {
            return;
        }
        tags.push(trimmed.to_owned());
    };
    for tag in array_strings(document.get("tags")) {
        push(tag);
    }
    let format = jstr(document, "format").unwrap_or_default();
    if format == "markdown" {
        if let Some(content) = jstr(document, "content") {
            for tag in extract_inline_tags(&content) {
                push(tag);
            }
        }
    }
    tags
}

fn raw_collection_names(conn: &Connection, document_id: &str, document: &Value) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut push = |name: String| {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return;
        }
        let key = normalize_library_filter_value(trimmed);
        if key.is_empty() || !seen.insert(key) {
            return;
        }
        names.push(trimmed.to_owned());
    };
    if let Some(name) = jstr(document, "collection") {
        push(name);
    }
    if let Ok(mut stmt) = conn.prepare(
        "SELECT c.data FROM collection_documents cd
         JOIN collections c ON c.id = cd.collection_id
         WHERE cd.document_id = ?1",
    ) {
        if let Ok(rows) = stmt.query_map(params![document_id], |row| row.get::<_, String>(0)) {
            for raw in rows.flatten() {
                if let Ok(collection) = serde_json::from_str::<Value>(&raw) {
                    if let Some(name) = jstr(&collection, "name") {
                        push(name);
                    }
                }
            }
        }
    }
    names
}

fn filter_delimited(values: &[String]) -> String {
    let normalized: Vec<String> = values
        .iter()
        .map(|value| normalize_library_filter_value(value).replace('|', " "))
        .filter(|value| !value.is_empty())
        .collect();
    if normalized.is_empty() {
        String::new()
    } else {
        format!("|{}|", normalized.join("|"))
    }
}

fn normalized_format(format: &str) -> String {
    goosh_core::search::normalize_library_format_value(format)
}

struct MarkdownBlock {
    chapter_id: String,
    chapter_title: String,
    paragraph_id: String,
    text: String,
}

fn markdown_blocks(document_id: &str, content: &str, fallback_title: &str) -> Vec<MarkdownBlock> {
    let normalized_content = content.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized_content.split('\n').collect();
    let mut blocks: Vec<MarkdownBlock> = Vec::new();
    let mut chapter_index = 0usize;
    let mut chapter_title = fallback_title.trim().to_owned();
    if chapter_title.is_empty() {
        chapter_title = "Note".to_string();
    }
    let mut paragraph_index = 0usize;
    let mut paragraph_lines: Vec<String> = Vec::new();

    let flush = |blocks: &mut Vec<MarkdownBlock>,
                 paragraph_lines: &mut Vec<String>,
                 paragraph_index: &mut usize,
                 chapter_index: usize,
                 chapter_title: &str| {
        let raw = paragraph_lines.join("\n");
        paragraph_lines.clear();
        let collapsed = raw.trim();
        if collapsed.is_empty() {
            return;
        }
        let chapter_id = format!("{document_id}-c{chapter_index}");
        let paragraph_id = format!("{document_id}-p{paragraph_index}");
        *paragraph_index += 1;
        blocks.push(MarkdownBlock {
            chapter_id,
            chapter_title: chapter_title.to_owned(),
            paragraph_id,
            text: collapsed.to_owned(),
        });
    };

    let mut index = 0usize;
    while index < lines.len() {
        let line = lines[index];
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            flush(
                &mut blocks,
                &mut paragraph_lines,
                &mut paragraph_index,
                chapter_index,
                &chapter_title,
            );
            let marker = trimmed.chars().next().unwrap_or('`');
            let mut code_lines: Vec<&str> = Vec::new();
            index += 1;
            while index < lines.len() {
                let candidate = lines[index].trim();
                if candidate.starts_with(&marker.to_string().repeat(3))
                    && candidate
                        .chars()
                        .all(|ch| ch == marker || ch.is_whitespace())
                {
                    break;
                }
                code_lines.push(lines[index]);
                index += 1;
            }
            let code = code_lines.join("\n");
            if !code.trim().is_empty() {
                let chapter_id = format!("{document_id}-c{chapter_index}");
                let paragraph_id = format!("{document_id}-p{paragraph_index}");
                paragraph_index += 1;
                blocks.push(MarkdownBlock {
                    chapter_id,
                    chapter_title: chapter_title.clone(),
                    paragraph_id,
                    text: code.trim().to_owned(),
                });
            }
            index += 1;
            continue;
        }
        if trimmed.starts_with('#') {
            let hashes = trimmed.chars().take_while(|ch| *ch == '#').count();
            let rest = trimmed[hashes..].trim();
            if (1..=6).contains(&hashes) && !rest.is_empty() {
                flush(
                    &mut blocks,
                    &mut paragraph_lines,
                    &mut paragraph_index,
                    chapter_index,
                    &chapter_title,
                );
                chapter_index += 1;
                chapter_title = rest.trim_end_matches('#').trim().to_owned();
                if chapter_title.is_empty() {
                    chapter_title = fallback_title.trim().to_owned();
                }
                index += 1;
                continue;
            }
        }
        if trimmed.is_empty() {
            flush(
                &mut blocks,
                &mut paragraph_lines,
                &mut paragraph_index,
                chapter_index,
                &chapter_title,
            );
            index += 1;
            continue;
        }
        let stripped = trimmed
            .strip_prefix("> ")
            .or_else(|| trimmed.strip_prefix('>'))
            .unwrap_or(trimmed)
            .trim();
        if stripped
            .chars()
            .all(|ch| matches!(ch, '-' | '*' | '_' | ' '))
            && !stripped.is_empty()
        {
            flush(
                &mut blocks,
                &mut paragraph_lines,
                &mut paragraph_index,
                chapter_index,
                &chapter_title,
            );
            index += 1;
            continue;
        }
        paragraph_lines.push(stripped.to_owned());
        index += 1;
    }
    flush(
        &mut blocks,
        &mut paragraph_lines,
        &mut paragraph_index,
        chapter_index,
        &chapter_title,
    );
    blocks
}

fn stored_chapter_blocks(
    conn: &Connection,
    document_id: &str,
) -> Result<Vec<MarkdownBlock>, String> {
    let mut stmt = conn
        .prepare("SELECT data FROM chapters WHERE document_id = ?1 ORDER BY order_index ASC")
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map(params![document_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    let mut blocks = Vec::new();
    for raw in rows {
        let raw = raw.map_err(|error| error.to_string())?;
        let chapter: Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
        let chapter_id = jstr(&chapter, "id").unwrap_or_else(|| format!("{document_id}-c0"));
        let chapter_title = jstr(&chapter, "title").unwrap_or_default();
        let paragraphs = chapter
            .get("paragraphs")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for paragraph in paragraphs {
            let kind = jstr(&paragraph, "kind").unwrap_or_else(|| "body".to_string());
            if kind == "pagePlaceholder" {
                continue;
            }
            let text = jstr(&paragraph, "text").unwrap_or_default();
            if text.trim().is_empty() {
                continue;
            }
            blocks.push(MarkdownBlock {
                chapter_id: jstr(&paragraph, "chapterId").unwrap_or_else(|| chapter_id.clone()),
                chapter_title: chapter_title.clone(),
                paragraph_id: jstr(&paragraph, "id").unwrap_or_default(),
                text,
            });
        }
    }
    Ok(blocks)
}

fn write_meta_version(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "INSERT INTO search_index_meta (key, value) VALUES ('version', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![SEARCH_INDEX_VERSION.to_string()],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn read_meta_version(conn: &Connection) -> Result<Option<i64>, String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM search_index_meta WHERE key = 'version'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    Ok(raw.and_then(|value| value.parse::<i64>().ok()))
}

pub fn remove_document(conn: &Connection, document_id: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM search_index WHERE document_id = ?1",
        params![document_id],
    )
    .map_err(|error| error.to_string())?;
    conn.execute(
        "DELETE FROM search_documents WHERE document_id = ?1",
        params![document_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

struct FtsRow<'a> {
    document_id: &'a str,
    chapter_id: &'a str,
    paragraph_id: &'a str,
    kind: &'a str,
    format: &'a str,
    title: &'a str,
    chapter_title: &'a str,
    tags: &'a str,
    collection: &'a str,
    text: &'a str,
}

fn insert_fts_row(conn: &Connection, row: &FtsRow<'_>) -> Result<(), String> {
    conn.execute(
        "INSERT INTO search_index
          (document_id, chapter_id, paragraph_id, kind, format, title, chapter_title, tags, collection, text)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            row.document_id,
            row.chapter_id,
            row.paragraph_id,
            row.kind,
            row.format,
            row.title,
            row.chapter_title,
            row.tags,
            row.collection,
            row.text
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

/// Rebuilds all search rows for one document from the stored document and its
/// derived chapter/paragraph content. Safe to call inside a transaction.
pub fn reindex_document(conn: &Connection, document_id: &str) -> Result<(), String> {
    remove_document(conn, document_id)?;
    insert_document_search_rows(conn, document_id)
}

/// Inserts search rows for one document without deleting existing rows first.
/// Used by the full rebuild after clearing the FTS tables: deleting per
/// document from the UNINDEXED `document_id` column would scan the growing FTS
/// table on every step and turn a rebuild into O(n²).
fn insert_document_search_rows(conn: &Connection, document_id: &str) -> Result<(), String> {
    let raw: Option<(String, Option<i64>)> = conn
        .query_row(
            "SELECT data, deleted_at FROM documents WHERE id = ?1",
            params![document_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((raw, deleted_at)) = raw else {
        return Ok(());
    };
    if deleted_at.is_some() {
        return Ok(());
    }
    let document: Value = serde_json::from_str(&raw).map_err(|error| error.to_string())?;
    let title = jstr(&document, "title").unwrap_or_default();
    let format_raw = jstr(&document, "format").unwrap_or_else(|| "pdf".to_string());
    let format = normalized_format(&format_raw);
    let description = jstr(&document, "description").unwrap_or_default();
    let updated_at = jint(&document, "updatedAt")
        .or_else(|| jint(&document, "createdAt"))
        .unwrap_or(0);
    let tags = raw_tags(&document);
    let collections = raw_collection_names(conn, document_id, &document);
    let tags_filter = filter_delimited(&tags);
    let collection_filter = filter_delimited(&collections);
    let tags_raw = serde_json::to_string(&tags).unwrap_or_else(|_| "[]".to_string());
    let collection_raw = serde_json::to_string(&collections).unwrap_or_else(|_| "[]".to_string());
    let tags_text = tags.join(" ");
    let collections_text = collections.join(" ");

    conn.execute(
        "INSERT INTO search_documents
          (document_id, format, title, description, tags_filter, tags_raw, collection_filter, collection_raw, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(document_id) DO UPDATE SET
           format = excluded.format,
           title = excluded.title,
           description = excluded.description,
           tags_filter = excluded.tags_filter,
           tags_raw = excluded.tags_raw,
           collection_filter = excluded.collection_filter,
           collection_raw = excluded.collection_raw,
           updated_at = excluded.updated_at",
        params![
            document_id,
            format,
            title,
            description,
            tags_filter,
            tags_raw,
            collection_filter,
            collection_raw,
            updated_at
        ],
    )
    .map_err(|error| error.to_string())?;

    insert_fts_row(
        conn,
        &FtsRow {
            document_id,
            chapter_id: "",
            paragraph_id: "",
            kind: "document",
            format: &format,
            title: &title,
            chapter_title: "",
            tags: &tags_text,
            collection: &collections_text,
            text: "",
        },
    )?;

    let blocks = if format == "markdown" {
        let content = jstr(&document, "content").unwrap_or_default();
        if content.trim().is_empty() {
            stored_chapter_blocks(conn, document_id)?
        } else {
            markdown_blocks(document_id, &content, &title)
        }
    } else {
        stored_chapter_blocks(conn, document_id)?
    };

    for block in blocks {
        insert_fts_row(
            conn,
            &FtsRow {
                document_id,
                chapter_id: &block.chapter_id,
                paragraph_id: &block.paragraph_id,
                kind: "paragraph",
                format: &format,
                title: &title,
                chapter_title: &block.chapter_title,
                tags: &tags_text,
                collection: &collections_text,
                text: &block.text,
            },
        )?;
    }
    Ok(())
}

pub fn clear_index(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM search_index", [])
        .map_err(|error| error.to_string())?;
    conn.execute("DELETE FROM search_documents", [])
        .map_err(|error| error.to_string())?;
    conn.execute("DELETE FROM search_index_meta", [])
        .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn rebuild_index(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM search_index", [])
        .map_err(|error| error.to_string())?;
    conn.execute("DELETE FROM search_documents", [])
        .map_err(|error| error.to_string())?;
    let ids: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT id FROM documents WHERE deleted_at IS NULL ORDER BY created_at ASC")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|error| error.to_string())?);
        }
        out
    };
    for id in ids {
        insert_document_search_rows(conn, &id)?;
    }
    write_meta_version(conn)?;
    Ok(())
}

pub fn ensure_index_version(conn: &Connection) -> Result<(), String> {
    let version = read_meta_version(conn)?;
    if version == Some(SEARCH_INDEX_VERSION) {
        return Ok(());
    }
    rebuild_index(conn)
}

pub fn populate_after_migration(conn: &Connection) -> Result<(), String> {
    rebuild_index(conn)
}

pub fn index_status(conn: &Connection) -> Result<SearchIndexStatus, String> {
    ensure_index_version(conn)?;
    let total_documents: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM documents WHERE deleted_at IS NULL",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    let indexed_documents: i64 = conn
        .query_row("SELECT COUNT(*) FROM search_documents", [], |row| {
            row.get(0)
        })
        .map_err(|error| error.to_string())?;
    Ok(SearchIndexStatus {
        state: "ready".to_string(),
        indexed_documents: indexed_documents.max(0) as usize,
        total_documents: total_documents.max(0) as usize,
        progress: Some(1.0),
        version: SEARCH_INDEX_VERSION,
        error: None,
    })
}

fn encode_uri_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric() || "-_.!~*'()".contains(ch) {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn note_href(document_id: &str) -> String {
    format!("/note/{}", encode_uri_component(document_id))
}

fn reader_href(
    document_id: &str,
    chapter_id: Option<&str>,
    paragraph_id: Option<&str>,
    start: Option<usize>,
    end: Option<usize>,
) -> String {
    let base = format!("/reader/{}", encode_uri_component(document_id));
    if chapter_id.is_none() && paragraph_id.is_none() {
        return base;
    }
    let mut parts: Vec<String> = Vec::new();
    if let Some(chapter) = chapter_id {
        parts.push(format!("chapter={}", encode_uri_component(chapter)));
    }
    if let Some(paragraph) = paragraph_id {
        parts.push(format!("paragraph={}", encode_uri_component(paragraph)));
    }
    if let (Some(start), Some(end)) = (start, end) {
        if end > start {
            parts.push(format!("start={start}"));
            parts.push(format!("end={end}"));
        }
    }
    if parts.is_empty() {
        base
    } else {
        format!("{base}?{}", parts.join("&"))
    }
}

fn tokenized_fields(fields: &[String]) -> Vec<Vec<LibraryToken>> {
    fields
        .iter()
        .map(|field| tokenize_library_text(field))
        .collect()
}

fn fields_match_terms(fields: &[Vec<LibraryToken>], terms: &[SearchQueryTerm]) -> bool {
    terms.iter().all(|term| {
        fields
            .iter()
            .any(|tokens| !find_library_term_matches(tokens, term).is_empty())
    })
}

fn collapse_for_snippet(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let units: Vec<u16> = collapsed.encode_utf16().collect();
    if units.len() > 160 {
        format!("{}…", String::from_utf16_lossy(&units[..160]))
    } else {
        collapsed
    }
}

fn item_from_metadata(
    document_id: &str,
    meta: &DocumentMeta,
    score: f64,
    terms: &[SearchQueryTerm],
) -> SearchResultItem {
    let format = meta.format.as_str();
    let title = meta.title.as_str();
    let tags = &meta.tags;
    let collections = &meta.collections;
    let description = meta.description.as_str();
    let is_note = format == "markdown";
    let mut snippet: LibrarySnippet = LibrarySnippet {
        snippet: collapse_for_snippet(description),
        matches: Vec::new(),
        first_start: None,
        first_end: None,
    };
    let tag_text = tags.join(", ");
    let collection_text = collections.join(", ");
    for candidate in [title, tag_text.as_str(), collection_text.as_str(), format] {
        if candidate.is_empty() {
            continue;
        }
        let tokens = tokenize_library_text(candidate);
        let all_match = terms
            .iter()
            .all(|term| !find_library_term_matches(&tokens, term).is_empty());
        if !all_match {
            continue;
        }
        let result = build_library_snippet(candidate, terms, 40, 90);
        if !result.matches.is_empty() {
            snippet = result;
            break;
        }
    }
    if snippet.snippet.is_empty() {
        snippet.snippet = collapse_for_snippet(title);
    }
    SearchResultItem {
        document_id: document_id.to_string(),
        format: format.to_string(),
        group: if is_note { "note" } else { "document" }.to_string(),
        title: title.to_string(),
        chapter_id: None,
        chapter_title: None,
        paragraph_id: None,
        snippet: snippet.snippet,
        matches: snippet
            .matches
            .into_iter()
            .map(|range| SearchMatchRange {
                start: range.start,
                end: range.end,
            })
            .collect(),
        score,
        href: if is_note {
            note_href(document_id)
        } else {
            reader_href(document_id, None, None, None, None)
        },
        tags: tags.to_vec(),
        collection: collections.first().cloned(),
    }
}

#[derive(Clone)]
struct DocumentMeta {
    format: String,
    title: String,
    description: String,
    tags: Vec<String>,
    collections: Vec<String>,
}

fn filters_sql(
    filters: &LibrarySearchFilters,
    alias: &str,
    params: &mut Vec<SqlValue>,
) -> Vec<String> {
    let mut clauses: Vec<String> = Vec::new();
    if !filters.format.is_empty() {
        let mut placeholders = Vec::new();
        for value in &filters.format {
            placeholders.push("?");
            params.push(SqlValue::Text(normalize_library_filter_value(value)));
        }
        clauses.push(format!("{alias}.format IN ({})", placeholders.join(", ")));
    }
    for tag in &filters.tag {
        clauses.push(format!("instr({alias}.tags_filter, ?) > 0"));
        let normalized = normalize_library_filter_value(tag).replace('|', " ");
        params.push(SqlValue::Text(format!("|{normalized}|")));
    }
    if !filters.collection.is_empty() {
        let mut options = Vec::new();
        for name in &filters.collection {
            options.push(format!("instr({alias}.collection_filter, ?) > 0"));
            let normalized = normalize_library_filter_value(name).replace('|', " ");
            params.push(SqlValue::Text(format!("|{normalized}|")));
        }
        clauses.push(format!("({})", options.join(" OR ")));
    }
    clauses
}

fn load_document_meta(
    row: &rusqlite::Row<'_>,
    offset: usize,
) -> Result<DocumentMeta, rusqlite::Error> {
    let format: String = row.get(offset)?;
    let title: String = row.get(offset + 1)?;
    let description: String = row.get(offset + 2)?;
    let tags_raw: String = row.get(offset + 3)?;
    let collection_raw: String = row.get(offset + 4)?;
    Ok(DocumentMeta {
        format,
        title,
        description,
        tags: serde_json::from_str::<Vec<String>>(&tags_raw).unwrap_or_default(),
        collections: serde_json::from_str::<Vec<String>>(&collection_raw).unwrap_or_default(),
    })
}

fn sort_and_trim(
    mut items: Vec<SearchResultItem>,
    limit: usize,
) -> (SearchGroups, Vec<SearchResultItem>, bool) {
    items.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.title.cmp(&b.title))
            .then_with(|| {
                a.paragraph_id
                    .clone()
                    .unwrap_or_default()
                    .cmp(&b.paragraph_id.clone().unwrap_or_default())
            })
    });
    let truncated = items.len() > limit;
    items.truncate(limit);
    let mut groups = SearchGroups::default();
    for item in &items {
        match item.group.as_str() {
            "note" => groups.notes.push(item.clone()),
            "document" => groups.documents.push(item.clone()),
            _ => groups.passages.push(item.clone()),
        }
    }
    (groups, items, truncated)
}

fn flatten_groups(groups: &SearchGroups) -> Vec<SearchResultItem> {
    let mut items = Vec::new();
    items.extend(groups.notes.iter().cloned());
    items.extend(groups.documents.iter().cloned());
    items.extend(groups.passages.iter().cloned());
    items
}

fn empty_response(parsed: &ParsedLibraryQuery, query: &str, idle: bool) -> SearchResponse {
    SearchResponse {
        query: query.to_string(),
        normalized_terms: parsed.normalized_terms.clone(),
        filters: parsed.filters.clone(),
        idle,
        groups: SearchGroups::default(),
        items: Vec::new(),
        total: 0,
        truncated: false,
    }
}

pub fn search_library(
    conn: &Connection,
    query: &str,
    explicit_filters: Option<&LibrarySearchFilters>,
    limit: Option<usize>,
) -> Result<SearchResponse, String> {
    ensure_index_version(conn)?;
    let parsed = parse_library_query(query, explicit_filters);
    let limit = limit
        .filter(|value| *value > 0)
        .unwrap_or(DEFAULT_LIMIT)
        .min(MAX_LIMIT);

    if parsed.is_idle {
        return Ok(empty_response(&parsed, query, true));
    }

    if !parsed.has_text {
        let has_filters = !parsed.filters.format.is_empty()
            || !parsed.filters.tag.is_empty()
            || !parsed.filters.collection.is_empty();
        if !has_filters {
            return Ok(empty_response(&parsed, query, false));
        }
        let mut params: Vec<SqlValue> = Vec::new();
        let filter_clauses = filters_sql(&parsed.filters, "d", &mut params);
        let where_sql = if filter_clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", filter_clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT d.document_id, d.format, d.title, d.description, d.tags_raw, d.collection_raw
             FROM search_documents d {where_sql} ORDER BY d.title ASC"
        );
        params.push(SqlValue::Integer((limit as i64) + 1));
        let final_sql = format!("{sql} LIMIT ?");
        let mut stmt = conn
            .prepare(&final_sql)
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(params_from_iter(params.iter()), |row| {
                let document_id: String = row.get(0)?;
                let meta = load_document_meta(row, 1)?;
                Ok((document_id, meta))
            })
            .map_err(|error| error.to_string())?;
        let mut items = Vec::new();
        for row in rows {
            let (document_id, meta) = row.map_err(|error| error.to_string())?;
            items.push(item_from_metadata(&document_id, &meta, 0.0, &[]));
        }
        let truncated = items.len() > limit;
        let (groups, _selected, _) = sort_and_trim(items, limit);
        let flattened = flatten_groups(&groups);
        let total = flattened.len();
        return Ok(SearchResponse {
            query: query.to_string(),
            normalized_terms: Vec::new(),
            filters: parsed.filters.clone(),
            idle: false,
            groups,
            items: flattened,
            total,
            truncated,
        });
    }

    let Some(match_expression) = fts5_match_expression(&parsed) else {
        return Ok(empty_response(&parsed, query, false));
    };

    let mut params: Vec<SqlValue> = vec![SqlValue::Text(match_expression)];
    let filter_clauses = filters_sql(&parsed.filters, "d", &mut params);
    let filter_sql = if filter_clauses.is_empty() {
        String::new()
    } else {
        format!("AND {}", filter_clauses.join(" AND "))
    };
    let fetch_limit = (limit * 4).clamp(200, 1000);
    params.push(SqlValue::Integer(fetch_limit as i64));

    let sql = format!(
        "SELECT s.document_id, s.chapter_id, s.paragraph_id, s.kind, s.chapter_title, s.text,
                d.format, d.title, d.description, d.tags_raw, d.collection_raw,
                -bm25(search_index, 0, 0, 0, 0, 0.2, 2.5, 1.5, 1.5, 0.6, 1.0) AS score
         FROM search_index s
         JOIN search_documents d ON d.document_id = s.document_id
         WHERE search_index MATCH ?
         {filter_sql}
         ORDER BY score DESC, d.title ASC
         LIMIT ?"
    );

    let mut stmt = conn.prepare(&sql).map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map(params_from_iter(params.iter()), |row| {
            let document_id: String = row.get(0)?;
            let chapter_id: String = row.get(1)?;
            let paragraph_id: String = row.get(2)?;
            let kind: String = row.get(3)?;
            let chapter_title: String = row.get(4)?;
            let text: String = row.get(5)?;
            let meta = load_document_meta(row, 6)?;
            let score: f64 = row.get(11)?;
            Ok((
                document_id,
                chapter_id,
                paragraph_id,
                kind,
                chapter_title,
                text,
                meta,
                score,
            ))
        })
        .map_err(|error| error.to_string())?;

    let mut note_best: std::collections::HashMap<String, SearchResultItem> =
        std::collections::HashMap::new();
    let mut document_best: std::collections::HashMap<String, SearchResultItem> =
        std::collections::HashMap::new();
    let mut passage_best: std::collections::HashMap<String, SearchResultItem> =
        std::collections::HashMap::new();

    let keep_best = |map: &mut std::collections::HashMap<String, SearchResultItem>,
                     key: String,
                     item: SearchResultItem| {
        let replace = match map.get(&key) {
            Some(existing) => item.score > existing.score,
            None => true,
        };
        if replace {
            map.insert(key, item);
        }
    };

    for row in rows {
        let (document_id, chapter_id, paragraph_id, kind, chapter_title, text, meta, score) =
            row.map_err(|error| error.to_string())?;
        let tags_text = meta.tags.join(" ");
        let collections_text = meta.collections.join(" ");
        let is_note = meta.format == "markdown";

        if kind == "paragraph" && !text.is_empty() {
            let text_tokens = tokenize_library_text(&text);
            let text_covers_terms = parsed
                .terms
                .iter()
                .all(|term| !find_library_term_matches(&text_tokens, term).is_empty());
            if !text_covers_terms {
                let fields = vec![
                    meta.title.clone(),
                    chapter_title.clone(),
                    tags_text.clone(),
                    collections_text.clone(),
                    meta.format.clone(),
                    text.clone(),
                ];
                let tokenized = tokenized_fields(&fields);
                if !fields_match_terms(&tokenized, &parsed.terms) {
                    continue;
                }
            }
            let snippet = build_library_snippet(&text, &parsed.terms, 40, 90);
            if let (Some(first_start), Some(first_end)) = (snippet.first_start, snippet.first_end) {
                let chapter_opt = if chapter_id.is_empty() {
                    None
                } else {
                    Some(chapter_id.clone())
                };
                let chapter_title_opt = if chapter_title.is_empty() {
                    None
                } else {
                    Some(chapter_title.clone())
                };
                let matches: Vec<SearchMatchRange> = snippet
                    .matches
                    .iter()
                    .map(|range| SearchMatchRange {
                        start: range.start,
                        end: range.end,
                    })
                    .collect();
                if is_note {
                    let item = SearchResultItem {
                        document_id: document_id.clone(),
                        format: meta.format.clone(),
                        group: "note".to_string(),
                        title: meta.title.clone(),
                        chapter_id: chapter_opt,
                        chapter_title: chapter_title_opt,
                        paragraph_id: Some(paragraph_id.clone()),
                        snippet: snippet.snippet.clone(),
                        matches,
                        score,
                        href: note_href(&document_id),
                        tags: meta.tags.clone(),
                        collection: meta.collections.first().cloned(),
                    };
                    keep_best(&mut note_best, document_id.clone(), item);
                } else {
                    let key = format!("{document_id}\u{0}{paragraph_id}");
                    let item = SearchResultItem {
                        document_id: document_id.clone(),
                        format: meta.format.clone(),
                        group: "passage".to_string(),
                        title: meta.title.clone(),
                        chapter_id: chapter_opt.clone(),
                        chapter_title: chapter_title_opt.clone(),
                        paragraph_id: Some(paragraph_id.clone()),
                        snippet: snippet.snippet.clone(),
                        matches,
                        score,
                        href: reader_href(
                            &document_id,
                            chapter_opt.as_deref(),
                            Some(paragraph_id.as_str()),
                            Some(first_start),
                            Some(first_end),
                        ),
                        tags: meta.tags.clone(),
                        collection: meta.collections.first().cloned(),
                    };
                    keep_best(&mut passage_best, key, item);
                }
                continue;
            }
            // Metadata-only hit on a paragraph collapses to a document result;
            // `text_covers_terms` false already verified the combined fields.
            if text_covers_terms {
                continue;
            }
        } else {
            let fields = vec![
                meta.title.clone(),
                chapter_title.clone(),
                tags_text,
                collections_text,
                meta.format.clone(),
                text,
            ];
            let tokenized = tokenized_fields(&fields);
            if !fields_match_terms(&tokenized, &parsed.terms) {
                continue;
            }
        }

        let item = item_from_metadata(&document_id, &meta, score, &parsed.terms);
        if is_note {
            keep_best(&mut note_best, document_id.clone(), item);
        } else {
            keep_best(&mut document_best, document_id.clone(), item);
        }
    }

    let mut candidates: Vec<SearchResultItem> = Vec::new();
    candidates.extend(note_best.into_values());
    candidates.extend(document_best.into_values());
    candidates.extend(passage_best.into_values());
    let (groups, _selected, truncated) = sort_and_trim(candidates, limit);
    let items = flatten_groups(&groups);
    let total = items.len();
    Ok(SearchResponse {
        query: query.to_string(),
        normalized_terms: parsed.normalized_terms,
        filters: parsed.filters,
        idle: false,
        groups,
        items,
        total,
        truncated,
    })
}

/// Collects document ids affected by a collection change for `apply_ops`.
pub fn collection_document_ids(conn: &Connection, collection_id: &str) -> Vec<String> {
    let mut ids = Vec::new();
    if let Ok(mut stmt) = conn
        .prepare("SELECT DISTINCT document_id FROM collection_documents WHERE collection_id = ?1")
    {
        if let Ok(rows) = stmt.query_map(params![collection_id], |row| row.get::<_, String>(0)) {
            for id in rows.flatten() {
                ids.push(id);
            }
        }
    }
    ids
}

pub fn chapter_document_id(conn: &Connection, chapter_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT document_id FROM chapters WHERE id = ?1",
        params![chapter_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
}

pub fn collection_document_row_document_id(conn: &Connection, row_id: &str) -> Option<String> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM collection_documents WHERE id = ?1",
            params![row_id],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    raw.and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| jstr(&value, "documentId"))
}

pub fn all_collection_document_ids(conn: &Connection) -> Vec<String> {
    let mut ids = Vec::new();
    if let Ok(mut stmt) = conn.prepare("SELECT DISTINCT document_id FROM collection_documents") {
        if let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) {
            for id in rows.flatten() {
                ids.push(id);
            }
        }
    }
    ids
}
